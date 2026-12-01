import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Chegada, Cronograma } from '../tipos';
import CalendarioCronograma, { marcasDeChegada } from './CalendarioCronograma';

// Dados fictícios
const ERVA = { id: 1, codigo: 'ERVA-A', nome: 'Erva A' };

const entrega = (id: number, dia: string, kg: string, previsao_id: number | null = 1) => ({
  id,
  previsao_id,
  erva: ERVA,
  origem: 'procompete' as const,
  data_recebimento: dia,
  kg_fresco: kg,
  observacao: null,
  registrado_por: { id: 1, nome: 'Usuária Teste' },
});

const prevista = (campos: Partial<Chegada>): Chegada => ({
  previsao_id: 1,
  erva: ERVA,
  origem: 'procompete',
  data_prevista: '2026-12-02',
  kg_previsto: '500.000',
  recebimentos: [],
  kg_recebido: '0',
  desvio_kg: null,
  situacao: 'aguardando',
  ...campos,
});

const resumo = (chegadas: Chegada[]) => marcasDeChegada(chegadas).map((m) => [m.dia, m.marca, m.kg]);

describe('marcasDeChegada', () => {
  it('entregue no dia e no kg previstos: uma marca verde no dia', () => {
    expect(resumo([prevista({ recebimentos: [entrega(1, '2026-12-02', '500.000')], kg_recebido: '500.000', desvio_kg: '0.000', situacao: 'recebida' })]))
      .toEqual([['2026-12-02', 'recebida', '500.000']]);
  });

  it('entregue em outro dia: a entrega fica no dia real e o previsto fica tracejado', () => {
    expect(resumo([prevista({ recebimentos: [entrega(1, '2026-12-04', '500.000')], kg_recebido: '500.000', desvio_kg: '0.000', situacao: 'recebida' })]))
      .toEqual([
        ['2026-12-04', 'com_desvio', '500.000'],
        ['2026-12-02', 'previsto_entregue', '500.000'],
      ]);
  });

  it('dividida em duas entregas: uma marca em cada dia, com o kg de cada', () => {
    const c = prevista({
      recebimentos: [entrega(1, '2026-12-02', '300.000'), entrega(2, '2026-12-03', '200.000')],
      kg_recebido: '500.000', desvio_kg: '0.000', situacao: 'recebida',
    });
    expect(resumo([c])).toEqual([
      ['2026-12-02', 'recebida', '300.000'],
      ['2026-12-03', 'com_desvio', '200.000'],
    ]);
  });

  it('no dia, mas com outro kg: âmbar', () => {
    expect(resumo([prevista({ recebimentos: [entrega(1, '2026-12-02', '420.000')], kg_recebido: '420.000', desvio_kg: '-80.000', situacao: 'recebida' })]))
      .toEqual([['2026-12-02', 'com_desvio', '420.000']]);
  });

  it('ainda não recebida fica no dia previsto; passou do dia, atrasada', () => {
    expect(resumo([prevista({}), prevista({ data_prevista: '2026-11-30', situacao: 'atrasada' })])).toEqual([
      ['2026-12-02', 'aguardando', '500.000'],
      ['2026-11-30', 'atrasada', '500.000'],
    ]);
  });

  it('não prevista fica no dia em que chegou', () => {
    const c = prevista({
      previsao_id: null, data_prevista: null, kg_previsto: null,
      recebimentos: [entrega(9, '2026-12-05', '150.000', null)], kg_recebido: '150.000', situacao: 'nao_prevista',
    });
    expect(resumo([c])).toEqual([['2026-12-05', 'nao_prevista', '150.000']]);
  });
});

describe('CalendarioCronograma', () => {
  it('entrega de previsão de fora do período aparece no dia em que chegou', () => {
    // Previsão para 27/11 (fora da tela de dezembro), entregue em 02/12
    const dados: Cronograma = {
      de: '2026-12-01', ate: '2026-12-31', hoje: '2026-12-10', planos: [], vigencia: [], alocacoes: [], bloqueios: [],
      chegadas: [prevista({
        data_prevista: '2026-11-27', recebimentos: [entrega(1, '2026-12-02', '500.000')],
        kg_recebido: '500.000', desvio_kg: '0.000', situacao: 'recebida',
      })],
    };
    render(<CalendarioCronograma dados={dados} />);

    const marca = screen.getByTitle(/^Com desvio\. Recebidos 500 kg de Erva A \(500 kg previstos para 27\/11\/2026\): em outro dia/);
    expect(marca).toHaveAttribute('data-marca', 'com_desvio');
    expect(marca.closest('[class*="min-h-28"]')).toHaveTextContent('02/12');
  });
});

describe('cores e manutenção no calendário', () => {
  const base: Cronograma = {
    de: '2026-12-01', ate: '2026-12-07', hoje: '2026-12-03', planos: [], vigencia: [], alocacoes: [], bloqueios: [], chegadas: [],
  };
  const comErva = (nome: string, codigo: string, campos: Partial<Chegada>) =>
    prevista({ erva: { id: 2, codigo, nome }, ...campos });

  it('a chegada tem a cor da erva e a situação no ícone', () => {
    render(<CalendarioCronograma dados={{ ...base, chegadas: [
      comErva('Agrião', 'AGRIAO', { recebimentos: [entrega(1, '2026-12-02', '500.000')], kg_recebido: '500.000', desvio_kg: '0.000', situacao: 'recebida' }),
      comErva('Camomila', 'CAMOMILA', { data_prevista: '2026-12-01', situacao: 'atrasada' }),
      comErva('Picão-preto', 'PICAO', { data_prevista: '2026-12-04' }),
      comErva('Fibra de acerola', 'FIBRA', { data_prevista: '2026-12-05' }),
    ] }} />);

    const marca = (m: string) => document.querySelector(`[data-marca="${m}"]`) as HTMLElement;
    // Recebida: bloco cheio na cor do agrião, ícone de recebida
    expect(marca('recebida').style.backgroundColor).toBe('rgb(129, 191, 77)');
    expect(marca('recebida')).toContainElement(screen.getByLabelText('Recebida'));
    // Ainda não chegou: só o contorno na cor da erva
    expect(marca('atrasada').style.borderColor).toBe('rgb(255, 153, 0)');
    expect(marca('atrasada').style.backgroundColor).toBe('rgb(255, 255, 255)');
    expect(marca('atrasada')).toContainElement(screen.getByLabelText('Atrasada'));
    const aguardando = [...document.querySelectorAll<HTMLElement>('[data-marca="aguardando"]')].map((e) => e.style.borderColor);
    expect(aguardando).toEqual(['rgb(0, 0, 0)', 'rgb(107, 104, 96)']); // picão preto; outra erva em cinza
  });

  it('secador em manutenção aparece em cada dia do bloqueio, com o motivo', () => {
    render(<CalendarioCronograma dados={{ ...base, bloqueios: [
      { secador: 'SCB01', inicio: '2026-11-28', fim: '2026-12-02', motivo: 'Manutenção planejada' },
    ] }} />);

    const dias = [...document.querySelectorAll('[data-manutencao="SCB01"]')];
    // 30/11 e 01/12 e 02/12 (a grade começa na segunda 30/11)
    expect(dias).toHaveLength(3);
    expect(dias[0]).toHaveAttribute('title', 'SCB01 parado de 28/11/2026 a 02/12/2026: Manutenção planejada');
    expect(dias[0]).toHaveTextContent('SCB01 · manutenção');
  });
});
