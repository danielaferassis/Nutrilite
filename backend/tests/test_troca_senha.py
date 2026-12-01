"""Troca de senha obrigatória no primeiro acesso.

Senha escolhida por um administrador (usuário novo ou senha redefinida) tem de
ser trocada pelo próprio usuário antes de ele usar o sistema. Login e sessão
reais (cookie), com dados fictícios.
"""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.acesso import TROCA_DE_SENHA_PENDENTE, get_usuario_atual
from app.main import app
from app.models import Sessao, Usuario, UsuarioGrupo
from app.security import hash_senha

EMAIL, PROVISORIA, NOVA = "novo@exemplo.com", "provisoria-123", "minha-senha-456"


@pytest.fixture
def login(db, cliente):
    conexao = db.connection()
    # grupo tem DEFAULT ... ON UPDATE do MySQL, que o SQLite não entende (a sessão lista os grupos)
    conexao.execute(text(
        "CREATE TABLE grupo (id INTEGER PRIMARY KEY, nome TEXT, descricao TEXT, ativo BOOLEAN,"
        " criado_em DATETIME DEFAULT CURRENT_TIMESTAMP, atualizado_em DATETIME DEFAULT CURRENT_TIMESTAMP)"
    ))
    for tabela in (UsuarioGrupo, Sessao):
        tabela.__table__.create(conexao)
    db.add(Usuario(id=50, nome="Novo", email=EMAIL, senha_hash=hash_senha(PROVISORIA), ativo=True, trocar_senha=True))
    db.connection().execute(text("INSERT INTO vw_permissao_usuario VALUES (50, 'demanda.consultar')"))
    db.commit()
    # Aqui vale a sessão de verdade (cookie), não o usuário fixo do conftest.
    # HTTPS: o cookie de sessão é Secure
    app.dependency_overrides.pop(get_usuario_atual)
    return TestClient(app, base_url="https://testserver")


def test_primeiro_acesso_exige_trocar_a_senha(login, db):
    resposta = login.post("/api/auth/login", json={"email": EMAIL, "senha": PROVISORIA})
    assert resposta.status_code == 200
    assert resposta.json()["usuario"]["trocar_senha"] is True

    # Antes da troca, nada além da sessão e da troca
    bloqueada = login.get("/api/demandas")
    assert (bloqueada.status_code, bloqueada.json()["detail"]) == (403, TROCA_DE_SENHA_PENDENTE)
    assert login.get("/api/auth/me").json()["usuario"]["trocar_senha"] is True

    # A senha nova não pode ser a provisória
    igual = login.post("/api/auth/senha", json={"senha_atual": PROVISORIA, "nova_senha": PROVISORIA})
    assert (igual.status_code, igual.json()["detail"]) == (400, "A nova senha deve ser diferente da atual")

    assert login.post("/api/auth/senha", json={"senha_atual": PROVISORIA, "nova_senha": NOVA}).status_code == 204
    assert login.get("/api/auth/me").json()["usuario"]["trocar_senha"] is False
    assert login.get("/api/demandas").status_code == 200

    # A provisória deixou de valer
    login.post("/api/auth/logout")
    assert login.post("/api/auth/login", json={"email": EMAIL, "senha": PROVISORIA}).status_code == 401
    assert login.post("/api/auth/login", json={"email": EMAIL, "senha": NOVA}).status_code == 200
