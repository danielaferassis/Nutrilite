import { Check, FileSpreadsheet } from 'lucide-react';
import { useState } from 'react';

import { apiFetch } from '../api';
import { useFeedback } from '../feedback';
import { ROTULO_ORIGEM, formatarKg, formatarSemana } from '../formatar';
import { logger } from '../logger';
import { Erva, ImportacaoPrevisoes as Resultado, LinhaImportacaoPrevisao, Origem } from '../tipos';
import { Alerta, AreaArquivo, Button, Etiqueta, Select } from './ui';

interface Escolhas {
  aba: string;
  erva_id: string;
  /** '' = deixa o servidor sugerir pelo nome da aba ("Pesquisa" = P&D). */
  origem: Origem | '';
}

const formulario = (arquivo: File, escolhas: Partial<Escolhas>) => {
  const dados = new FormData();
  dados.append('arquivo', arquivo);
  Object.entries(escolhas).forEach(([campo, valor]) => {
    if (valor) dados.append(campo, valor);
  });
  return dados;
};

function Lista({ titulo, linhas, kg }: { titulo: string; linhas: LinhaImportacaoPrevisao[]; kg: (l: LinhaImportacaoPrevisao) => string }) {
  if (linhas.length === 0) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">{titulo} ({linhas.length})</summary>
      <ul className="mt-1 max-h-40 overflow-auto pl-4 text-suave">
        {linhas.map((l) => (
          <li key={`${l.semana}-${l.origem}`}>
            Semana {formatarSemana(l.semana)} · {ROTULO_ORIGEM[l.origem]} · {kg(l)}
            {l.linha !== null && <span className="text-xs"> (linha {l.linha})</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * Importa a planilha "Acompanhamento Produção de Ervas": em cada aba de erva, as colunas em
 * amarelo ("PREENCHER") de cada semana viram previsões semanais. "Volume Fazenda" e "Volume
 * ProCompet" (agrião) já dizem a origem; "In Natura kg" usa a origem da aba ou a escolhida.
 * Primeiro mostra a prévia (nada gravado); a confirmação sincroniza as semanas da aba
 * que ainda não começaram.
 */
export default function ImportacaoPrevisoes({ ervas, aoImportar }: { ervas: Erva[]; aoImportar: () => void }) {
  const feedback = useFeedback();
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [escolhas, setEscolhas] = useState<Escolhas>({ aba: '', erva_id: '', origem: '' });
  const [previa, setPrevia] = useState<Resultado | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const verPrevia = async (doArquivo: File, novas: Partial<Escolhas>) => {
    setOcupado(true);
    setErro(null);
    try {
      const resposta = await apiFetch<Resultado>('/previsoes/importacao/previa', {
        method: 'POST',
        body: formulario(doArquivo, novas),
      });
      setPrevia(resposta);
      setEscolhas({
        aba: resposta.aba,
        erva_id: resposta.erva_id ? String(resposta.erva_id) : '',
        // Sem escolha do usuário, só vale a sugestão: nada de assumir uma origem padrão
        origem: novas.origem || resposta.origem_sugerida || '',
      });
    } catch (err) {
      setPrevia(null);
      setErro(err instanceof Error ? err.message : String(err));
    } finally {
      setOcupado(false);
    }
  };

  const escolherArquivo = (novo: File | null) => {
    setArquivo(novo);
    setPrevia(null);
    // Arquivo novo: aba, erva e origem vêm da sugestão do servidor
    if (novo) verPrevia(novo, {});
  };

  const mudar = (campo: keyof Escolhas) => (e: { target: { value: string } }) => {
    const novas = { ...escolhas, [campo]: e.target.value };
    // Outra aba: deixa o servidor sugerir a erva e a origem dela
    if (campo === 'aba') {
      novas.erva_id = '';
      novas.origem = '';
    }
    setEscolhas(novas);
    if (arquivo) verPrevia(arquivo, novas);
  };

  const limpar = () => {
    setArquivo(null);
    setPrevia(null);
    setErro(null);
  };

  const mudancas = previa ? previa.criar.length + previa.alterar.length + previa.remover.length : 0;
  // Origem só é pedida quando alguma coluna amarela não a define ("In Natura kg")
  const origemOk = !previa?.origem_necessaria || !!escolhas.origem;
  const podeConfirmar =
    !!previa && !!arquivo && !!escolhas.erva_id && origemOk && previa.erros.length === 0 && mudancas > 0;
  const origensDaPrevia = previa
    ? [...new Set(previa.colunas.map((c) => c.origem).filter((o): o is Origem => o !== null))]
    : [];

  const confirmar = async () => {
    if (!previa || !arquivo) return;
    const erva = ervas.find((e) => String(e.id) === escolhas.erva_id)?.nome ?? 'erva';
    const ok = await feedback.confirmar({
      titulo: 'Importar previsões?',
      mensagem:
        `${erva} · ${origensDaPrevia.map((o) => ROTULO_ORIGEM[o]).join(' e ')} · aba "${previa.aba}".\n\n` +
        `Criar ${previa.criar.length}, alterar ${previa.alterar.length} e remover ${previa.remover.length} previsão(ões).`,
      rotuloConfirmar: 'Importar',
    });
    if (!ok) return;
    setOcupado(true);
    try {
      const resultado = await apiFetch<Resultado>('/previsoes/importacao', {
        method: 'POST',
        body: formulario(arquivo, escolhas),
      });
      logger.info(`Planilha importada: aba ${resultado.aba}, ${resultado.criar.length} criadas`);
      limpar();
      aoImportar();
      feedback.sucesso(
        'Previsões importadas',
        `${resultado.criar.length} criada(s), ${resultado.alterar.length} alterada(s) e ${resultado.remover.length} removida(s). Elas já entram nas próximas simulações.`
      );
    } catch (err) {
      feedback.erro('Não foi possível importar a planilha', err);
    } finally {
      setOcupado(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-verde-100 text-verde-700">
          <FileSpreadsheet aria-hidden="true" className="size-4" />
        </span>
        <div>
          <h3 className="text-[15px] font-semibold text-tinta">Importar planilha de acompanhamento</h3>
          <p className="text-[13px] text-suave">
            Uma aba por erva: as colunas em amarelo ("PREENCHER") de cada semana viram a previsão da semana, por origem.
            Semanas que já começaram não mudam. Você vê o que muda antes de confirmar.
          </p>
        </div>
      </div>

      <AreaArquivo
        rotulo="Arquivo"
        aceita=".xlsx"
        arquivo={arquivo}
        aoEscolher={(novo) => (novo ? escolherArquivo(novo) : limpar())}
        desabilitado={ocupado}
      />

      {erro && <Alerta>{erro}</Alerta>}

      {previa && (
        <>
          <div className={`grid grid-cols-1 gap-3 ${previa.origem_necessaria ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
            <Select id="importacao-aba" label="Aba" value={escolhas.aba} onChange={mudar('aba')} disabled={ocupado}>
              {previa.abas.map((aba) => <option key={aba} value={aba}>{aba}</option>)}
            </Select>
            <Select id="importacao-erva" label="Erva" value={escolhas.erva_id} onChange={mudar('erva_id')} disabled={ocupado}>
              <option value="">Escolha…</option>
              {ervas.map((e) => <option key={e.id} value={e.id}>{e.nome}</option>)}
            </Select>
            {previa.origem_necessaria && (
              <Select id="importacao-origem" label="Origem" value={escolhas.origem} onChange={mudar('origem')} disabled={ocupado}>
                <option value="">Escolha…</option>
                {Object.entries(ROTULO_ORIGEM).map(([valor, rotulo]) => <option key={valor} value={valor}>{rotulo}</option>)}
              </Select>
            )}
          </div>

          <p className="rounded-lg bg-white px-3 py-2 text-sm text-suave ring-1 ring-borda">
            {previa.colunas.length > 0 && (
              <>
                {previa.colunas.length > 1 ? 'Colunas lidas' : 'Coluna lida'}:{' '}
                {previa.colunas.map((c, i) => (
                  <span key={c.coluna}>
                    {i > 0 && ', '}
                    <strong>{c.cabecalho}</strong> ({c.coluna}{c.origem ? ` → ${ROTULO_ORIGEM[c.origem]}` : ''})
                  </span>
                ))}
                {' · '}
              </>
            )}
            {previa.de && previa.ate && <>semanas de {formatarSemana(previa.de)} até {formatarSemana(previa.ate)} · </>}
            {formatarKg(previa.total_kg)} previstos na aba
          </p>

          {previa.erros.length > 0 && (
            <Alerta>
              A planilha tem {previa.erros.length} erro(s); nada será gravado até corrigir:
              <ul className="mt-1 list-disc pl-5">
                {previa.erros.slice(0, 10).map((e, i) => (
                  <li key={i}>{e.coluna}{e.linha}: {e.mensagem}</li>
                ))}
                {previa.erros.length > 10 && <li>… e mais {previa.erros.length - 10}</li>}
              </ul>
            </Alerta>
          )}

          {previa.avisos.map((aviso) => (
            <Alerta key={aviso} tipo="aviso">{aviso}</Alerta>
          ))}

          {previa.erva_id && origemOk && previa.erros.length === 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <Etiqueta cor="verde">Criar: {previa.criar.length}</Etiqueta>
                <Etiqueta cor="azul">Alterar: {previa.alterar.length}</Etiqueta>
                <Etiqueta cor="vermelho">Remover: {previa.remover.length}</Etiqueta>
              </div>
              {mudancas === 0 && <p className="text-sm text-suave">Nada muda: as semanas abertas já estão iguais à planilha.</p>}
              <Lista titulo="Criar" linhas={previa.criar} kg={(l) => formatarKg(l.kg_fresco!)} />
              <Lista titulo="Alterar" linhas={previa.alterar} kg={(l) => `${formatarKg(l.kg_atual!)} → ${formatarKg(l.kg_fresco!)}`} />
              <Lista titulo="Remover" linhas={previa.remover} kg={(l) => formatarKg(l.kg_atual!)} />
            </div>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={limpar} disabled={ocupado}>Cancelar</Button>
            <Button variant="primary" icone={Check} onClick={confirmar} disabled={!podeConfirmar} carregando={ocupado}>
              Confirmar importação
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
