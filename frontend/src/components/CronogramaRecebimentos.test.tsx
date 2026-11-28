import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { escritas, renderizarTela, respostaPendente } from '../test/apiFalsa';
import { capturarDownloads, linhasCsv } from '../test/download';
import CronogramaRecebimentos from './CronogramaRecebimentos';

// Dados fictícios
const ERVA = { id: 1, codigo: 'ERVA-A', nome: 'Erva A' };

const RECEBIMENTO = {
  id: 3,
  previsao_id: 1,
  erva: ERVA,
  origem: 'procompete',
  data_recebimento: '2026-12-02',
  kg_fresco: '500.000',
  observacao: null,
  registrado_por: { id: 1, nome: 'Usuária Teste' },
};

const CRONOGRAMA = {
  de: '2026-12-01',
  ate: '2026-12-07',
  hoje: '2026-12-05',
  planos: [],
  vigencia: [],
  alocacoes: [],
  chegadas: [
    {
      // Semana de 30/11; hoje é sábado 05/12: a sexta passou e faltaram 300 kg
      previsao_id: 1,
      erva: ERVA,
      origem: 'procompete',
      semana: '2026-11-30',
      prazo_entrega: '2026-12-04',
      kg_previsto: '800.000',
      recebimentos: [RECEBIMENTO],
      kg_recebido: '500.000',
      desvio_kg: '-300.000',
      desvio_pct: -37.5,
      situacao: 'fora_da_previsao',
      ajustada: false,
      talhao: null,
    },
  ],
};

const rotas = (extra = {}) => ({ 'GET /cronograma': CRONOGRAMA, 'GET /ervas': [], ...extra });

describe('CronogramaRecebimentos', () => {
  it('corrige o kg do recebimento com PATCH, sem mexer em erva e origem', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = renderizarTela(
      <CronogramaRecebimentos />,
      rotas({ 'PATCH /recebimentos/3': (corpo: object) => ({ ...RECEBIMENTO, ...corpo }) }),
      ['recebimento.registrar']
    );

    await usuario.click(await screen.findByText('corrigir'));
    expect(screen.getByText('Corrigir recebimento de Erva A (Procompete)')).toBeInTheDocument();
    // Correção não troca a erva nem a origem
    expect(screen.queryByLabelText('Origem')).not.toBeInTheDocument();
    // A entrega continua presa à semana da previsão
    const data = screen.getByLabelText('Data da entrega');
    expect(data).toHaveValue('02/12/2026');
    expect(data).toHaveAttribute('min', '2026-11-30');
    expect(data).toHaveAttribute('max', '2026-12-05');

    const kg = screen.getByLabelText('Kg de erva fresca recebidos');
    await usuario.clear(kg);
    await usuario.type(kg, '520');
    await usuario.click(screen.getByText('Salvar correção'));

    await screen.findByText('Recebimento corrigido');
    expect(escritas(chamadas)).toEqual([
      { metodo: 'PATCH', caminho: '/recebimentos/3', busca: '', corpo: { kg_fresco: '520' } },
    ]);
  });

  it('quem só consulta não vê corrigir nem remover', async () => {
    renderizarTela(<CronogramaRecebimentos />, rotas(), ['cronograma.consultar']);

    await screen.findByText('Previsões semanais e entregas');
    expect(screen.queryByText('corrigir')).not.toBeInTheDocument();
    expect(screen.queryByText('remover')).not.toBeInTheDocument();
  });

  describe('exportação', () => {
    afterEach(() => vi.restoreAllMocks());

    it('baixa as chegadas com previsto, recebido e desvio', async () => {
      const usuario = userEvent.setup();
      const arquivos = capturarDownloads();
      renderizarTela(<CronogramaRecebimentos />, rotas(), ['cronograma.consultar']);

      // Só a seção de chegadas tem dados neste cenário (sem plano aprovado)
      await usuario.click(await screen.findByText('Baixar (Excel)'));

      expect(arquivos[0].nome).toBe('chegadas_2026-12-01_a_2026-12-07.csv');
      const linhas = await linhasCsv(arquivos[0].blob);
      expect(linhas[0]).toBe(
        'Previsão;Erva;Origem;Semana (segunda);Entrega até;Previsto (kg);Entregas;Recebido (kg);Desvio (kg);Desvio (%);Situação;Ajustada pelo PCP'
      );
      expect(linhas[1]).toBe('1;Erva A;Procompete;30/11/2026;04/12/2026;800;02/12/2026: 500;500;-300;-37,5;Fora da previsão;');
    });
  });

  it('mostra desvio em kg e %, e "faltam" enquanto a semana está em andamento', async () => {
    const emAndamento = {
      ...CRONOGRAMA.chegadas[0], previsao_id: 2, situacao: 'em_andamento', desvio_kg: '-200.000', desvio_pct: -25,
    };
    const aberta = {
      ...CRONOGRAMA.chegadas[0], previsao_id: 3, semana: '2026-12-07', prazo_entrega: '2026-12-11',
      recebimentos: [], kg_recebido: '0', desvio_kg: null, desvio_pct: null, situacao: 'aberta',
    };
    renderizarTela(
      <CronogramaRecebimentos />,
      rotas({ 'GET /cronograma': { ...CRONOGRAMA, chegadas: [...CRONOGRAMA.chegadas, emAndamento, aberta] } }),
      ['recebimento.registrar']
    );

    const linha = (texto: string) => screen.getByText(texto).closest('tr')!;
    await screen.findByText('#3');
    expect(linha('#1')).toHaveTextContent('-300 kg');
    expect(linha('#1')).toHaveTextContent('-37,5%');
    expect(linha('#2')).toHaveTextContent('faltam 200 kg');
    // Semana que ainda não começou não aceita entrega
    expect(linha('#3')).not.toHaveTextContent('Registrar entrega');
    expect(linha('#2')).toHaveTextContent('Registrar entrega');
  });

  it('mostra na linha do tempo os dias em que cada aprovado vale', async () => {
    const plano = (id: number, versao: number, inicio: string, fim: string) => ({
      id, versao, status: 'aprovado', inicio, fim, viavel: true, observacao: null,
      criado_por: { id: 1, nome: 'Usuária Teste' }, criado_em: '2026-11-20T10:00:00Z',
      aprovado_por: { id: 1, nome: 'Usuária Teste' }, aprovado_em: '2026-11-20T11:00:00Z',
    });
    renderizarTela(
      <CronogramaRecebimentos />,
      rotas({
        'GET /cronograma': {
          ...CRONOGRAMA,
          planos: [plano(10, 1, '2026-12-01', '2026-12-05'), plano(11, 2, '2026-12-04', '2026-12-07')],
          // v2 assumiu os dias 4 e 5: v1 continua valendo só de 1 a 3
          vigencia: [
            { plano_id: 10, versao: 1, inicio: '2026-12-01', fim: '2026-12-03' },
            { plano_id: 11, versao: 2, inicio: '2026-12-04', fim: '2026-12-07' },
          ],
        },
      }),
      ['plano.consultar']
    );

    expect(await screen.findByText('Aprovado (em parte)')).toBeInTheDocument();
    expect(screen.getByTestId('vigente-v1')).toHaveTextContent('01/12/2026 a 03/12/2026');
    expect(screen.getByTestId('vigente-v2')).toHaveTextContent('04/12/2026 a 07/12/2026');
  });

  it('duplo clique em registrar grava um recebimento só (QA A7)', async () => {
    const usuario = userEvent.setup();
    const pendente = respostaPendente({ ...RECEBIMENTO, id: 4, kg_fresco: '300.000' });
    const { chamadas } = renderizarTela(
      <CronogramaRecebimentos />,
      rotas({ 'POST /recebimentos': pendente.rota }),
      ['recebimento.registrar']
    );

    await usuario.click(await screen.findByText('Registrar entrega'));
    // Hoje (05/12) é depois do domingo? Não: a data sugerida é hoje, dentro da semana
    expect(screen.getByLabelText('Data da entrega')).toHaveValue('05/12/2026');
    await usuario.type(screen.getByLabelText('Kg de erva fresca recebidos'), '300');
    const registrar = screen.getByRole('button', { name: /^Registrar$/ });
    await usuario.dblClick(registrar);
    await usuario.click(registrar);

    expect(registrar).toBeDisabled();
    pendente.responder();
    await screen.findByText('Entrega registrada');
    expect(escritas(chamadas)).toEqual([
      expect.objectContaining({ metodo: 'POST', caminho: '/recebimentos', corpo: expect.objectContaining({ kg_fresco: '300' }) }),
    ]);
  });
});
