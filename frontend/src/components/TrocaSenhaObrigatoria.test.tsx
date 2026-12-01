import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SessaoProvider } from '../sessao';
import { Resposta, USUARIO_TESTE, escritas, instalarApiFalsa } from '../test/apiFalsa';

// Dados fictícios
const pendente = { usuario: { ...USUARIO_TESTE, trocar_senha: true }, permissoes: ['demanda.consultar'] };
const trocada = { ...pendente, usuario: { ...pendente.usuario, trocar_senha: false } };

const renderizar = (senha: unknown = new Resposta(204)) => {
  let me = pendente;
  const chamadas = instalarApiFalsa({
    'GET /auth/me': () => me,
    'POST /auth/senha': () => {
      if (!(senha instanceof Resposta) || senha.status === 204) me = trocada;
      return senha;
    },
  });
  render(<SessaoProvider><p>Tela do sistema</p></SessaoProvider>);
  return chamadas;
};

const preencher = async (atual: string, nova: string, confirmacao = nova) => {
  const usuario = userEvent.setup();
  await usuario.type(await screen.findByLabelText('Senha provisória'), atual);
  await usuario.type(screen.getByLabelText('Nova senha'), nova);
  await usuario.type(screen.getByLabelText('Confirme a nova senha'), confirmacao);
  await usuario.click(screen.getByRole('button', { name: 'Salvar e continuar' }));
};

describe('TrocaSenhaObrigatoria', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('com a senha provisória, o sistema só abre depois da troca', async () => {
    const chamadas = renderizar();

    expect(await screen.findByText('Crie a sua senha')).toBeInTheDocument();
    expect(screen.queryByText('Tela do sistema')).not.toBeInTheDocument();

    await preencher('provisoria-123', 'minha-senha-456');

    expect(await screen.findByText('Tela do sistema')).toBeInTheDocument();
    expect(escritas(chamadas).map((c) => [c.caminho, c.corpo])).toEqual([
      ['/auth/senha', { senha_atual: 'provisoria-123', nova_senha: 'minha-senha-456' }],
    ]);
  });

  it('confirmação diferente ou senha igual à provisória não são enviadas', async () => {
    const chamadas = renderizar();

    await preencher('provisoria-123', 'minha-senha-456', 'outra-senha-789');
    expect(screen.getByText('A confirmação não é igual à nova senha.')).toBeInTheDocument();

    await userEvent.clear(screen.getByLabelText('Nova senha'));
    await userEvent.clear(screen.getByLabelText('Confirme a nova senha'));
    await userEvent.type(screen.getByLabelText('Nova senha'), 'provisoria-123');
    await userEvent.type(screen.getByLabelText('Confirme a nova senha'), 'provisoria-123');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar e continuar' }));
    expect(screen.getByText('A nova senha deve ser diferente da senha provisória.')).toBeInTheDocument();

    expect(escritas(chamadas)).toEqual([]);
  });

  it('senha provisória errada mostra o erro do backend e continua na troca', async () => {
    renderizar(new Resposta(400, { detail: 'Senha atual incorreta' }));

    await preencher('errada-000', 'minha-senha-456');

    expect(await screen.findByText('Senha atual incorreta')).toBeInTheDocument();
    expect(screen.queryByText('Tela do sistema')).not.toBeInTheDocument();
  });
});
