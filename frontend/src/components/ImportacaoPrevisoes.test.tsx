import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { Resposta, escritas, renderizarTela } from '../test/apiFalsa';
import EntradaPrevisoes from './EntradaPrevisoes';
import ImportacaoPrevisoes from './ImportacaoPrevisoes';

// Dados fictícios
const ERVAS = [
  { id: 1, codigo: 'ERVA-A', nome: 'Erva A', ativo: true, regime_horas_dia: '24', espera_maxima_dias: 2 },
  { id: 2, codigo: 'ERVA-B', nome: 'Erva B', ativo: true, regime_horas_dia: '12', espera_maxima_dias: 2 },
];

const PREVIA = {
  aplicada: false,
  abas: ['Agro - Erva A', 'Resumo'],
  aba: 'Agro - Erva A',
  colunas: [{ coluna: 'D', cabecalho: 'In Natura kg', origem: 'fazenda_propria' }],
  erva_sugerida_id: 1,
  erva_id: 1,
  origem_necessaria: true,
  origem_sugerida: 'fazenda_propria',
  origem: 'fazenda_propria',
  de: '2026-11-30',
  ate: '2026-12-14',
  total_kg: '1500.000',
  criar: [{ semana: '2026-11-30', origem: 'fazenda_propria', kg_fresco: '600.000', kg_atual: null, previsao_id: null, linha: 29 }],
  alterar: [{ semana: '2026-12-07', origem: 'fazenda_propria', kg_fresco: '900.000', kg_atual: '800.000', previsao_id: 7, linha: 30 }],
  remover: [],
  avisos: [],
  erros: [],
};

const ARQUIVO = new File(['planilha'], 'acompanhamento.xlsx');

const enviarArquivo = async (usuario: ReturnType<typeof userEvent.setup>) =>
  usuario.upload(await screen.findByLabelText('Arquivo'), ARQUIVO);

describe('ImportacaoPrevisoes', () => {
  it('mostra a prévia, refaz com a erva escolhida e confirma com aba, erva e origem', async () => {
    const usuario = userEvent.setup();
    const aoImportar = vi.fn();
    const { chamadas } = renderizarTela(
      <ImportacaoPrevisoes ervas={ERVAS} aoImportar={aoImportar} />,
      {
        'POST /previsoes/importacao/previa': (corpo: Record<string, unknown>) => ({
          ...PREVIA,
          erva_id: corpo.erva_id ? Number(corpo.erva_id) : PREVIA.erva_id,
        }),
        'POST /previsoes/importacao': { ...PREVIA, aplicada: true },
      },
      ['previsao.gerenciar']
    );

    await enviarArquivo(usuario);

    expect(await screen.findByText('Criar: 1')).toBeInTheDocument();
    expect(screen.getByText('Alterar: 1')).toBeInTheDocument();
    expect(screen.getByLabelText('Erva')).toHaveValue('1');
    expect(screen.getByLabelText('Origem')).toHaveValue('fazenda_propria');
    expect(screen.getByText('In Natura kg')).toBeInTheDocument();
    expect(screen.getByText(/Semana 30\/11 a 06\/12\/2026 · Fazenda Própria/)).toBeInTheDocument();
    expect(screen.getByText(/Semana 30\/11 a 06\/12\/2026/)).toBeInTheDocument();
    // A primeira prévia vai só com o arquivo: o servidor sugere aba, erva e origem
    const primeira = escritas(chamadas)[0].corpo;
    expect(primeira.arquivo).toBeInstanceOf(File);
    expect(primeira.aba).toBeUndefined();
    expect(primeira.origem).toBeUndefined();

    await usuario.selectOptions(screen.getByLabelText('Erva'), '2');
    await waitFor(() => expect(escritas(chamadas)).toHaveLength(2));
    expect(escritas(chamadas)[1].corpo).toMatchObject({ aba: 'Agro - Erva A', erva_id: '2', origem: 'fazenda_propria' });

    await usuario.click(await screen.findByRole('button', { name: 'Confirmar importação' }));
    await usuario.click(await screen.findByRole('button', { name: 'Importar' }));

    await waitFor(() => expect(aoImportar).toHaveBeenCalled());
    const aplicar = escritas(chamadas).at(-1)!;
    expect(aplicar.caminho).toBe('/previsoes/importacao');
    expect(aplicar.corpo).toMatchObject({ aba: 'Agro - Erva A', erva_id: '2', origem: 'fazenda_propria' });
    expect(await screen.findByText('Previsões importadas')).toBeInTheDocument();
  });

  it('agrião: colunas Fazenda e ProCompet já trazem a origem; não pede origem', async () => {
    const usuario = userEvent.setup();
    const aoImportar = vi.fn();
    const agriao = {
      ...PREVIA,
      aba: 'Agro-Proc - Erva A',
      colunas: [
        { coluna: 'P', cabecalho: 'Volume Fazenda', origem: 'fazenda_propria' },
        { coluna: 'Q', cabecalho: 'Volume ProCompet', origem: 'procompete' },
      ],
      origem_necessaria: false,
      origem_sugerida: null,
      origem: null,
      criar: [
        { semana: '2026-11-30', origem: 'fazenda_propria', kg_fresco: '5400.000', kg_atual: null, previsao_id: null, linha: 53 },
        { semana: '2026-11-30', origem: 'procompete', kg_fresco: '800.000', kg_atual: null, previsao_id: null, linha: 53 },
      ],
      alterar: [],
    };
    const { chamadas } = renderizarTela(
      <ImportacaoPrevisoes ervas={ERVAS} aoImportar={aoImportar} />,
      {
        'POST /previsoes/importacao/previa': agriao,
        'POST /previsoes/importacao': { ...agriao, aplicada: true },
      },
      ['previsao.gerenciar']
    );

    await enviarArquivo(usuario);

    expect(await screen.findByText('Criar: 2')).toBeInTheDocument();
    expect(screen.queryByLabelText('Origem')).not.toBeInTheDocument();
    expect(screen.getByText('Volume Fazenda')).toBeInTheDocument();
    expect(screen.getByText('Volume ProCompet')).toBeInTheDocument();
    expect(screen.getByText(/Semana 30\/11 a 06\/12\/2026 · Procompete · 800 kg/)).toBeInTheDocument();

    await usuario.click(screen.getByRole('button', { name: 'Confirmar importação' }));
    await usuario.click(await screen.findByRole('button', { name: 'Importar' }));
    await waitFor(() => expect(aoImportar).toHaveBeenCalled());
    const aplicar = escritas(chamadas).at(-1)!;
    expect(aplicar.corpo).toMatchObject({ aba: 'Agro-Proc - Erva A', erva_id: '1' });
    expect(aplicar.corpo.origem).toBeUndefined();
  });

  it('aba que mistura origens: sem sugestão, só confirma depois de escolher', async () => {
    const usuario = userEvent.setup();
    renderizarTela(
      <ImportacaoPrevisoes ervas={ERVAS} aoImportar={vi.fn()} />,
      {
        'POST /previsoes/importacao/previa': (corpo: Record<string, unknown>) =>
          corpo.origem
            ? { ...PREVIA, aba: 'Agro-Proc - Erva A', origem_sugerida: null, origem: corpo.origem,
                colunas: [{ coluna: 'D', cabecalho: 'In Natura kg', origem: corpo.origem }] }
            : { ...PREVIA, aba: 'Agro-Proc - Erva A', origem_sugerida: null, origem: null, criar: [], alterar: [],
                colunas: [{ coluna: 'D', cabecalho: 'In Natura kg', origem: null }],
                avisos: ['Escolha a origem desta aba'] },
      },
      ['previsao.gerenciar']
    );

    await enviarArquivo(usuario);

    expect(await screen.findByText('Escolha a origem desta aba')).toBeInTheDocument();
    // Nada de assumir "Fazenda Própria" só porque é a primeira opção
    expect(screen.getByLabelText('Origem')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Confirmar importação' })).toBeDisabled();

    await usuario.selectOptions(screen.getByLabelText('Origem'), 'procompete');
    expect(await screen.findByText('Criar: 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirmar importação' })).toBeEnabled();
  });

  it('com erro na planilha lista os erros e não deixa confirmar', async () => {
    const usuario = userEvent.setup();
    renderizarTela(
      <ImportacaoPrevisoes ervas={ERVAS} aoImportar={vi.fn()} />,
      {
        'POST /previsoes/importacao/previa': {
          ...PREVIA,
          erros: [{ linha: 5, coluna: 'G', mensagem: "Valor não numérico: 'abc'" }],
        },
      },
      ['previsao.gerenciar']
    );

    await enviarArquivo(usuario);

    expect(await screen.findByText("G5: Valor não numérico: 'abc'")).toBeInTheDocument();
    expect(screen.queryByText('Criar: 1')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirmar importação' })).toBeDisabled();
  });

  it('arquivo fora do layout mostra a mensagem do servidor', async () => {
    const usuario = userEvent.setup();
    renderizarTela(
      <ImportacaoPrevisoes ervas={ERVAS} aoImportar={vi.fn()} />,
      {
        'POST /previsoes/importacao/previa': new Resposta(422, {
          detail: "A aba 'Resumo' não está no formato do acompanhamento: não encontrei as colunas 'Mês', 'Semana' e 'In Natura kg' (ou 'Volume (kg)')",
        }),
      },
      ['previsao.gerenciar']
    );

    await enviarArquivo(usuario);

    expect(await screen.findByText(/não encontrei as colunas 'Mês', 'Semana'/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirmar importação' })).not.toBeInTheDocument();
  });

  it('na tela de previsões, só quem gerencia todas vê a importação', async () => {
    renderizarTela(
      <EntradaPrevisoes />,
      { 'GET /previsoes': [], 'GET /ervas': ERVAS },
      ['previsao.propria']
    );

    expect(await screen.findByText('A importação da planilha é feita pelo PCP.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Arquivo')).not.toBeInTheDocument();
  });
});
