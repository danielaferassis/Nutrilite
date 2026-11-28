import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { Tabela } from './Tabela';

// Dados fictícios: 30 linhas, a 7 e a 27 são da "Erva B"
const LINHAS = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, erva: i % 20 === 6 ? 'Erva B' : 'Erva A' }));
const COLUNAS = [
  { titulo: 'ID', valor: (l: (typeof LINHAS)[number]) => `#${l.id}`, texto: (l: (typeof LINHAS)[number]) => `#${l.id}`, ordenar: (l: (typeof LINHAS)[number]) => l.id },
  { titulo: 'Erva', valor: (l: (typeof LINHAS)[number]) => l.erva, texto: (l: (typeof LINHAS)[number]) => l.erva, filtro: 'opcoes' as const },
];

// Só as linhas de dados (o cabeçalho pode ter a linha de filtros)
const ids = () =>
  [...screen.getByRole('table').querySelectorAll('tbody tr')].map((linha) => linha.querySelector('td')!.textContent);

describe('Tabela com paginação', () => {
  it('sem porPagina, mostra tudo (as outras telas não mudam)', () => {
    render(<Tabela colunas={COLUNAS} linhas={LINHAS} chave={(l) => l.id} />);
    expect(ids()).toHaveLength(30);
    expect(screen.queryByRole('navigation', { name: 'Paginação' })).not.toBeInTheDocument();
  });

  it('mostra uma página por vez e anda entre elas', async () => {
    const usuario = userEvent.setup();
    render(<Tabela colunas={COLUNAS} linhas={LINHAS} chave={(l) => l.id} porPagina={10} />);

    expect(ids()).toEqual(['#1', '#2', '#3', '#4', '#5', '#6', '#7', '#8', '#9', '#10']);
    expect(screen.getByText('1–10 de 30 · página 1 de 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeDisabled();

    await usuario.click(screen.getByRole('button', { name: 'Próxima página' }));
    await usuario.click(screen.getByRole('button', { name: 'Próxima página' }));
    expect(ids()[0]).toBe('#21');
    expect(screen.getByText('21–30 de 30 · página 3 de 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Próxima página' })).toBeDisabled();
  });

  it('filtro e ordenação valem para todas as linhas e voltam à 1ª página', async () => {
    const usuario = userEvent.setup();
    render(<Tabela colunas={COLUNAS} linhas={LINHAS} chave={(l) => l.id} porPagina={10} />);
    await usuario.click(screen.getByRole('button', { name: 'Próxima página' }));

    // Ordenar por ID decrescente: a 1ª página mostra as maiores de todas as 30
    await usuario.click(screen.getByRole('button', { name: /ID/ }));
    await usuario.click(screen.getByRole('button', { name: /ID/ }));
    expect(ids()[0]).toBe('#30');
    expect(screen.getByText(/página 1 de 3/)).toBeInTheDocument();

    // Filtrar: só a Erva B, de qualquer página
    await usuario.click(screen.getByRole('button', { name: /Filtrar por coluna/ }));
    await usuario.selectOptions(screen.getByLabelText('Filtrar Erva'), 'Erva B');
    expect(ids()).toEqual(['#27', '#7']);
    expect(screen.getByText('1–2 de 2 · página 1 de 1')).toBeInTheDocument();
  });

  it('troca o tamanho da página', async () => {
    const usuario = userEvent.setup();
    render(<Tabela colunas={COLUNAS} linhas={LINHAS} chave={(l) => l.id} porPagina={10} />);

    await usuario.selectOptions(screen.getByLabelText('Linhas por página'), '25');
    expect(ids()).toHaveLength(25);
    expect(screen.getByText('1–25 de 30 · página 1 de 2')).toBeInTheDocument();
  });

  it('recarregar com menos linhas mantém a página dentro do limite', async () => {
    const usuario = userEvent.setup();
    const { rerender } = render(<Tabela colunas={COLUNAS} linhas={LINHAS} chave={(l) => l.id} porPagina={10} />);
    await usuario.click(screen.getByRole('button', { name: 'Próxima página' }));
    await usuario.click(screen.getByRole('button', { name: 'Próxima página' }));

    // A última página some (ex.: exclusões): fica na última que existe
    rerender(<Tabela colunas={COLUNAS} linhas={LINHAS.slice(0, 15)} chave={(l) => l.id} porPagina={10} />);
    expect(ids()).toEqual(['#11', '#12', '#13', '#14', '#15']);
    expect(screen.getByText('11–15 de 15 · página 2 de 2')).toBeInTheDocument();
  });
});
