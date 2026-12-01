import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ResultadoSimulacao } from '../tipos';
import { capturarDownloads } from '../test/download';
import ResultadoPlano, { Cronograma } from './ResultadoPlano';

// Dados fictícios: plano de 01/12 a 07/12
const alocacao = (demanda_id: string | null, kg_fresco: number) => ({
  secador: 'SEC-1',
  erva: 'ERVA-A',
  dia: '2026-12-02',
  kg_fresco,
  horas_secagem: 4,
  horas_setup: 1,
  lote_id: '1',
  demanda_id,
});

const necessidade = (demanda_id: string, kg_fresco: number, prazo: string) => ({
  demanda_id,
  erva: 'ERVA-A',
  kg_meta: kg_fresco / 5,
  estagio_meta: 'desidratado' as const,
  kg_fresco,
  prazo,
});

const RESULTADO: ResultadoSimulacao = {
  inicio: '2026-12-01',
  fim: '2026-12-07',
  viavel: false,
  necessidades: [
    necessidade('1', 500, '2026-12-05'), // coberta
    necessidade('2', 400, '2026-12-06'), // atraso: recebe 100
    necessidade('3', 600, '2026-12-10'), // vence depois do fim: recebe 200
  ],
  alocacoes: [alocacao('1', 500), alocacao('2', 100), alocacao('3', 200), alocacao(null, 50)],
  pendencias: [],
  kpis: { nao_atendido_no_prazo_kg: { 'ERVA-A': 300 }, a_cobrir_apos_horizonte_kg: { 'ERVA-A': 400 } },
  avisos: [],
};

// Linha da demanda na tabela de necessidades (o "#1" também aparece como lote no detalhe)
const linhaDa = (demanda: string) => {
  const tabela = screen.getByRole('table', { name: 'Necessidade de erva fresca (cálculo reverso)' });
  return within(tabela).getByText(demanda).closest('tr')!;
};

describe('ResultadoPlano', () => {
  it('mostra quanto cada demanda recebeu e separa atraso de "próximo plano"', () => {
    render(<ResultadoPlano resultado={RESULTADO} />);

    expect(linhaDa('#1')).toHaveTextContent('Coberta');
    expect(linhaDa('#2')).toHaveTextContent('100 kg');
    expect(linhaDa('#2')).toHaveTextContent('300 kg');
    expect(linhaDa('#2')).toHaveTextContent('Atraso');
    expect(linhaDa('#3')).toHaveTextContent('200 kg');
    expect(linhaDa('#3')).toHaveTextContent('Continua no próximo plano');
  });

  it('avisa o que ainda falta para as demandas que vencem depois do fim', () => {
    render(<ResultadoPlano resultado={RESULTADO} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      'Demandas que vencem depois de 07/12/2026 já recebem a secagem deste plano. Ainda faltam 400 kg de ERVA-A'
    );
  });

  it('sem demanda futura, não mostra o aviso', () => {
    render(<ResultadoPlano resultado={{ ...RESULTADO, kpis: { a_cobrir_apos_horizonte_kg: {} } }} />);

    expect(screen.queryByText(/vencem depois de/)).not.toBeInTheDocument();
  });

  it('mostra a perda por erva, sem somar ervas diferentes (QA M1)', () => {
    const kpis = {
      kg_perdido: { 'ERVA-A': 4500, 'ERVA-B': 0, 'ERVA-C': 120 },
      perda_pct: { 'ERVA-A': 90, 'ERVA-B': 0, 'ERVA-C': 12.5 },
    };
    render(<ResultadoPlano resultado={{ ...RESULTADO, kpis }} />);

    expect(screen.getByText('Perda ERVA-A').closest('div.rounded-xl')).toHaveTextContent('4.500 kg');
    expect(screen.getByText('Perda ERVA-A').closest('div.rounded-xl')).toHaveTextContent('90% da oferta');
    expect(screen.getByText('Perda ERVA-C').closest('div.rounded-xl')).toHaveTextContent('120 kg');
    expect(screen.queryByText('Perda ERVA-B')).not.toBeInTheDocument();
    expect(screen.queryByText('Perda de erva fresca')).not.toBeInTheDocument();
  });

  it('sem perda, diz isso explicitamente', () => {
    render(<ResultadoPlano resultado={{ ...RESULTADO, kpis: { kg_perdido: { 'ERVA-A': 0 }, perda_pct: { 'ERVA-A': 0 } } }} />);

    expect(screen.getByText('Perda de erva fresca').closest('div.rounded-xl')).toHaveTextContent('0 kg');
  });

  describe('exportação', () => {
    afterEach(() => vi.restoreAllMocks());

    it('baixa o cronograma com o nome do plano e o período', async () => {
      const arquivos = capturarDownloads();
      render(<ResultadoPlano resultado={RESULTADO} nomeArquivo="plano-v3" />);

      await userEvent.click(screen.getByText('Baixar cronograma (Excel)'));

      const [{ nome, blob }] = arquivos;
      expect(nome).toBe('plano-v3_cronograma_2026-12-01_a_2026-12-07.csv');
      // O arquivo começa com o BOM do UTF-8 (o blob.text() o descarta ao decodificar)
      expect([...new Uint8Array(await blob.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const linhas = (await blob.text()).split('\r\n');
      expect(linhas[0]).toBe('Dia;Secador;Erva;Kg de fresco;Horas de secagem;Horas de setup;Lote;Demanda');
      expect(linhas[1]).toBe('02/12/2026;SEC-1;ERVA-A;500;4;1;1;1');
      expect(linhas[4]).toBe('02/12/2026;SEC-1;ERVA-A;50;4;1;1;sem demanda');
    });

    it('as necessidades saem com a mesma situação da tela', async () => {
      const arquivos = capturarDownloads();
      render(<ResultadoPlano resultado={RESULTADO} />);

      await userEvent.click(screen.getByText('Baixar necessidades (Excel)'));

      const linhas = (await arquivos[0].blob.text()).split('\r\n');
      expect(arquivos[0].nome).toBe('simulacao_necessidades_2026-12-01_a_2026-12-07.csv');
      expect(linhas[2]).toBe('2;ERVA-A;80;Desidratado;400;06/12/2026;100;300;Atraso');
      expect(linhas[3]).toBe('3;ERVA-A;120;Desidratado;600;10/12/2026;200;400;Continua no próximo plano');
    });
  });
});

describe('Cronograma por secador com manutenção', () => {
  it('dia em manutenção mostra o motivo em vez de "livre", também sem alocação', () => {
    render(<Cronograma
      alocacoes={[alocacao('1', 500)]}
      bloqueios={[{ secador: 'SEC-2', inicio: '2026-11-30', fim: '2026-12-03', motivo: 'Manutenção planejada' }]}
      periodo={{ de: '2026-12-01', ate: '2026-12-07' }}
    />);

    // SEC-2 não tem alocação, mas está parado: entra na grade, em 01/12, 02/12 e 03/12
    const dias = [...document.querySelectorAll('[data-manutencao="SEC-2"]')];
    expect(dias).toHaveLength(3);
    expect(dias[0]).toHaveTextContent('ManutençãoManutenção planejada');
    expect(dias[0]).toHaveAttribute('title', 'SEC-2 parado de 30/11/2026 a 03/12/2026: Manutenção planejada');
    expect(screen.getByLabelText('tem manutenção no período')).toBeInTheDocument();
    // Os dias sem nada no SEC-1 continuam "livre"
    expect(screen.getAllByText('livre')).toHaveLength(2);
  });

  it('plano que manda secar num dia bloqueado mostra o conflito', () => {
    render(<Cronograma
      alocacoes={[alocacao('1', 500)]}
      bloqueios={[{ secador: 'SEC-1', inicio: '2026-12-02', fim: '2026-12-02', motivo: 'Quebra' }]}
      periodo={{ de: '2026-12-01', ate: '2026-12-07' }}
    />);

    expect(screen.getByText('Em manutenção').closest('[title]')).toHaveAttribute(
      'title', 'SEC-1 parado de 02/12/2026 a 02/12/2026: Quebra. O plano manda secar neste dia: simule de novo.',
    );
    expect(screen.getAllByText('ERVA-A').length).toBeGreaterThan(0); // bloco e legenda
  });
});

describe('cores dos blocos de secagem', () => {
  it('cada erva tem a cor do cliente, com texto legível', () => {
    const bloco = (erva: string) => ({ ...alocacao('1', 100), erva });
    render(<Cronograma alocacoes={[bloco('AGRIAO'), { ...bloco('SALSA'), secador: 'SEC-2' }, { ...bloco('ERVA-A'), secador: 'SEC-3' }]} />);

    const estilo = (erva: string) => (screen.getByTitle(new RegExp(`^${erva} no`)) as HTMLElement).style;
    expect([estilo('AGRIAO').backgroundColor, estilo('AGRIAO').color]).toEqual(['rgb(129, 191, 77)', 'rgb(28, 27, 24)']);
    expect([estilo('SALSA').backgroundColor, estilo('SALSA').color]).toEqual(['rgb(39, 83, 23)', 'rgb(255, 255, 255)']);
    expect(estilo('ERVA-A').backgroundColor).toBe('rgb(107, 104, 96)'); // erva sem cor definida: cinza
  });
});
