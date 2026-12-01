import { KeyRound, LogOut } from 'lucide-react';
import { FormEvent, useState } from 'react';

import { apiFetch, textoDoErro } from '../api';
import { logger } from '../logger';
import { SessaoAtual } from '../tipos';
import FundoLogin, { FUNDO_LOGIN } from './FundoLogin';
import { Alerta, Button, Input, LogoCompleto } from './ui';

/**
 * Primeiro acesso (ou senha redefinida pelo administrador): o usuário cria a
 * própria senha antes de usar o sistema. O backend bloqueia todo o resto
 * enquanto a troca estiver pendente; esta tela é só o caminho para fazê-la.
 */
export default function TrocaSenhaObrigatoria({
  sessao,
  aoTrocar,
}: {
  sessao: SessaoAtual;
  aoTrocar: (sessao: SessaoAtual) => void;
}) {
  const [form, setForm] = useState({ atual: '', nova: '', confirmacao: '' });
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (form.nova !== form.confirmacao) return setErro('A confirmação não é igual à nova senha.');
    if (form.nova === form.atual) return setErro('A nova senha deve ser diferente da senha provisória.');
    setErro('');
    setEnviando(true);
    try {
      await apiFetch('/auth/senha', {
        method: 'POST',
        body: JSON.stringify({ senha_atual: form.atual, nova_senha: form.nova }),
      });
      logger.info('Senha provisória trocada no primeiro acesso');
      aoTrocar(await apiFetch<SessaoAtual>('/auth/me'));
    } catch (err) {
      setErro(textoDoErro(err));
      setEnviando(false);
    }
  };

  const sair = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    window.location.href = '/login';
  };

  return (
    <div
      className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-12"
      style={{ background: FUNDO_LOGIN }}
    >
      <FundoLogin />
      <div className="relative w-full max-w-md animate-surge">
        <div className="relative overflow-hidden rounded-xl border border-verde-700/15 bg-white p-10 shadow-[0_1px_2px_rgb(33_30_22/0.05),0_20px_50px_-16px_rgb(20_50_30/0.25)] ring-4 ring-white/60">
          <div aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-verde-700 via-verde-600 to-lima-500" />
          <div className="mb-6 flex flex-col items-center gap-3 text-center">
            <LogoCompleto altura={36} />
            <h1 className="text-lg font-semibold text-tinta">Crie a sua senha</h1>
            <p className="text-sm text-suave">
              Olá, {sessao.usuario.nome}. A senha que você recebeu é provisória: antes de continuar, escolha uma senha
              só sua (pelo menos 8 caracteres).
            </p>
          </div>

          <form onSubmit={enviar} className="flex flex-col gap-4">
            {erro && <Alerta>{erro}</Alerta>}
            <Input
              label="Senha provisória"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={form.atual}
              onChange={(e) => setForm({ ...form, atual: e.target.value })}
              required
            />
            <Input
              label="Nova senha"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              value={form.nova}
              onChange={(e) => setForm({ ...form, nova: e.target.value })}
              required
            />
            <Input
              label="Confirme a nova senha"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              value={form.confirmacao}
              onChange={(e) => setForm({ ...form, confirmacao: e.target.value })}
              required
            />
            <Button type="submit" tamanho="lg" icone={KeyRound} carregando={enviando} className="mt-2 w-full">
              {enviando ? 'Salvando…' : 'Salvar e continuar'}
            </Button>
            <Button type="button" variant="secondary" icone={LogOut} onClick={sair} className="w-full">
              Sair
            </Button>
          </form>
        </div>
      </div>
    </div>
  );
}
