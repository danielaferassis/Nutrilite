import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { USUARIO_TESTE, escritas, renderizarTela, respostaPendente } from '../test/apiFalsa';
import EntradaPrevisoes from './EntradaPrevisoes';

// Dados fictícios
const ERVAS = [{ id: 1, codigo: 'ERVA-A', nome: 'Erva A', ativo: true, regime_horas_dia: '24', espera_maxima_dias: 2 }];
const OUTRA_FONTE = { id: 9, nome: 'Outra Fonte' };

const previsao = (id: number, extra = {}) => ({
  id,
  erva: { id: 1, codigo: 'ERVA-A', nome: 'Erva A' },
  origem: 'procompete',
  semana: '2027-03-01',
  prazo_entrega: '2027-03-05',
  kg_fresco: '800.000',
  talhao: null,
  observacao: null,
  importada: false,
  recebida: false,
  travada: false,
  ajustes: [],
  criado_por: { id: USUARIO_TESTE.id, nome: USUARIO_TESTE.nome },
  ...extra,
});

const linhaDa = (id: number) => screen.getByText(`#${id}`).closest('tr')!;

describe('EntradaPrevisoes', () => {
  it('mostra a semana e o prazo de entrega (sexta)', async () => {
    renderizarTela(<EntradaPrevisoes />, { 'GET /previsoes': [previsao(1)], 'GET /ervas': ERVAS }, ['previsao.gerenciar']);

    await screen.findByText('#1');
    expect(linhaDa(1)).toHaveTextContent('01/03 a 07/03/2027');
    expect(linhaDa(1)).toHaveTextContent('entrega até sex 05/03');
    expect(linhaDa(1)).toHaveTextContent('Aberta');
  });

  it('semana travada: a fonte só vê "Travada"; o PCP vê "Ajustar kg"', async () => {
    const travada = previsao(2, { travada: true, recebida: true });
    renderizarTela(
      <EntradaPrevisoes />,
      { 'GET /previsoes': [previsao(1), travada], 'GET /ervas': ERVAS },
      ['previsao.propria']
    );

    await screen.findByText('#2');
    expect(linhaDa(1)).toHaveTextContent('Editar');
    expect(linhaDa(2)).toHaveTextContent('Travada');
    expect(linhaDa(2)).not.toHaveTextContent('Editar');
    expect(linhaDa(2)).not.toHaveTextContent('Excluir');
    expect(linhaDa(2)).not.toHaveTextContent('Ajustar kg');
  });

  it('PCP ajusta o kg da semana travada com motivo', async () => {
    const usuario = userEvent.setup();
    const travada = previsao(1, { travada: true });
    const { chamadas } = renderizarTela(
      <EntradaPrevisoes />,
      {
        'GET /previsoes': [travada],
        'GET /ervas': ERVAS,
        'PATCH /previsoes/1': (corpo: object) => ({ ...travada, ...corpo }),
      },
      ['previsao.gerenciar']
    );

    await usuario.click(await screen.findByText('Ajustar kg'));
    expect(screen.getByText('Ajustar previsão #1')).toBeInTheDocument();
    // Semana, erva e origem são o compromisso da semana: não mudam
    expect(screen.getByLabelText('Semana (escolha qualquer dia)')).toBeDisabled();
    expect(screen.getByLabelText('Matéria-prima')).toBeDisabled();

    const kg = screen.getByLabelText('Erva fresca na semana (kg)');
    await usuario.clear(kg);
    await usuario.type(kg, '600');
    await usuario.type(screen.getByLabelText('Motivo do ajuste'), 'perda na colheita');
    await usuario.click(screen.getByText('Salvar ajuste'));

    await screen.findByText('Previsão #1 ajustada');
    expect(escritas(chamadas)).toEqual([
      { metodo: 'PATCH', caminho: '/previsoes/1', busca: '', corpo: { kg_fresco: '600', motivo: 'perda na colheita' } },
    ]);
  });

  it('mostra quando a previsão foi ajustada depois de travar', async () => {
    const ajuste = {
      id: 1, kg_anterior: '800.000', kg_novo: '600.000', motivo: 'perda', ajustado_por: { id: 2, nome: 'PCP' },
      ajustado_em: '2027-03-01T10:00:00Z',
    };
    renderizarTela(
      <EntradaPrevisoes />,
      { 'GET /previsoes': [previsao(1, { travada: true, ajustes: [ajuste] })], 'GET /ervas': ERVAS },
      ['previsao.gerenciar']
    );

    await screen.findByText('#1');
    expect(linhaDa(1)).toHaveTextContent('ajustada depois de travar');
  });

  it('Fonte fornecedora só altera as próprias previsões', async () => {
    renderizarTela(
      <EntradaPrevisoes />,
      { 'GET /previsoes': [previsao(1), previsao(2, { criado_por: OUTRA_FONTE })], 'GET /ervas': ERVAS },
      ['previsao.propria']
    );

    await screen.findByText('#2');
    expect(linhaDa(1)).toHaveTextContent('Editar');
    expect(linhaDa(2)).not.toHaveTextContent('Editar');
  });

  it('muda a semana com PATCH: qualquer dia vira a segunda-feira', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = renderizarTela(
      <EntradaPrevisoes />,
      {
        'GET /previsoes': [previsao(1)],
        'GET /ervas': ERVAS,
        'PATCH /previsoes/1': (corpo: object) => ({ ...previsao(1), ...corpo }),
      },
      ['previsao.gerenciar']
    );

    await usuario.click(await screen.findByText('Editar'));
    expect(screen.getByText('Editar previsão #1')).toBeInTheDocument();

    const semana = screen.getByLabelText('Semana (escolha qualquer dia)');
    await usuario.clear(semana);
    await usuario.type(semana, '2027-03-11'); // quinta-feira
    expect(screen.getByText('Semana de 08/03 a 14/03/2027 · entrega até sex 12/03')).toBeInTheDocument();
    await usuario.click(screen.getByText('Salvar alterações'));

    await screen.findByText('Previsão #1 atualizada');
    expect(escritas(chamadas)).toEqual([
      { metodo: 'PATCH', caminho: '/previsoes/1', busca: '', corpo: { semana: '2027-03-08' } },
    ]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('cancelar a edição limpa o formulário sem chamar a API', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = renderizarTela(
      <EntradaPrevisoes />,
      { 'GET /previsoes': [previsao(1)], 'GET /ervas': ERVAS },
      ['previsao.gerenciar']
    );

    await usuario.click(await screen.findByText('Editar'));
    expect(screen.getByLabelText('Erva fresca na semana (kg)')).toHaveValue(800);
    await usuario.click(screen.getByText('Cancelar'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Reabrir como previsão nova: formulário limpo
    await usuario.click(screen.getByRole('button', { name: 'Nova previsão' }));
    expect(screen.getByText('Nova previsão semanal')).toBeInTheDocument();
    expect(screen.getByLabelText('Erva fresca na semana (kg)')).toHaveValue(null);
    expect(escritas(chamadas)).toEqual([]);
  });

  it('duplo clique em salvar envia uma vez só (QA A7)', async () => {
    const usuario = userEvent.setup();
    const pendente = respostaPendente(previsao(1, { kg_fresco: '700.000' }));
    const { chamadas } = renderizarTela(
      <EntradaPrevisoes />,
      { 'GET /previsoes': [previsao(1)], 'GET /ervas': ERVAS, 'PATCH /previsoes/1': pendente.rota },
      ['previsao.gerenciar']
    );

    await usuario.click(await screen.findByText('Editar'));
    const kg = screen.getByLabelText('Erva fresca na semana (kg)');
    await usuario.clear(kg);
    await usuario.type(kg, '700');
    const salvar = screen.getByRole('button', { name: /Salvar alterações/ });
    await usuario.dblClick(salvar);
    await usuario.click(salvar);

    expect(salvar).toBeDisabled();
    pendente.responder();
    await screen.findByText('Previsão #1 atualizada');
    expect(escritas(chamadas)).toHaveLength(1);
  });
});
