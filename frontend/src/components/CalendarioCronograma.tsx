import { Truck } from 'lucide-react';

import { DIAS_SEMANA, formatarData, formatarKg } from '../formatar';
import { Chegada, Cronograma as CronogramaT } from '../tipos';
import { CORES_ERVA } from './ResultadoPlano';
import { Legenda } from './ui';

// Datas ISO sem passar pelo fuso do navegador
const utc = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DIA_MS = 86_400_000;
// 0 = segunda … 6 = domingo (mesma convenção do backend)
const diaSemana = (d: string) => (new Date(utc(d)).getUTCDay() + 6) % 7;

type Marca = 'aguardando' | 'atrasada' | 'recebida' | 'com_desvio' | 'nao_prevista' | 'previsto_entregue';

const COR_MARCA: Record<Marca, string> = {
  aguardando: 'border-borda bg-white text-suave',
  atrasada: 'border-red-300 bg-red-50 text-red-700',
  recebida: 'border-verde-600/40 bg-verde-50 text-verde-700',
  com_desvio: 'border-amber-300 bg-amber-50 text-amber-800',
  nao_prevista: 'border-blue-200 bg-blue-50 text-blue-800',
  // Dia previsto de uma previsão entregue em outro dia: só a referência
  previsto_entregue: 'border-dashed border-borda bg-white text-suave opacity-70',
};

interface MarcaChegada {
  dia: string;
  marca: Marca;
  erva: string;
  kg: string;
  titulo: string;
}

/**
 * Onde cada chegada aparece no calendário:
 * - cada entrega real, no dia em que chegou, com o kg recebido. Verde se a
 *   previsão foi entregue no dia e no kg previstos; âmbar se veio em outro dia
 *   ou com outro kg; azul se não havia previsão;
 * - a previsão ainda não recebida, no dia previsto (aguardando ou atrasada);
 * - a previsão recebida só em outros dias deixa no dia previsto uma marca
 *   tracejada, para mostrar o deslocamento.
 */
export function marcasDeChegada(chegadas: Chegada[]): MarcaChegada[] {
  const marcas: MarcaChegada[] = [];
  for (const c of chegadas) {
    const erva = c.erva.nome;
    if (c.data_prevista === null) {
      for (const r of c.recebimentos) {
        marcas.push({ dia: r.data_recebimento, marca: 'nao_prevista', erva, kg: r.kg_fresco,
          titulo: `Chegada não prevista de ${erva}: ${formatarKg(r.kg_fresco)}` });
      }
      continue;
    }
    const previsto = `${formatarKg(c.kg_previsto ?? 0)} previstos para ${formatarData(c.data_prevista)}`;
    if (c.recebimentos.length === 0) {
      marcas.push({ dia: c.data_prevista, marca: c.situacao === 'atrasada' ? 'atrasada' : 'aguardando', erva,
        kg: c.kg_previsto ?? '0', titulo: `Chegada prevista de ${erva}: ${previsto}${c.situacao === 'atrasada' ? ' (não chegou)' : ''}` });
      continue;
    }
    const semDesvio = Number(c.desvio_kg ?? 0) === 0;
    for (const r of c.recebimentos) {
      const noDia = r.data_recebimento === c.data_prevista;
      const desvios = [noDia ? '' : 'em outro dia', semDesvio ? '' : `desvio de ${formatarKg(c.desvio_kg ?? 0)} na previsão`]
        .filter(Boolean).join(', ');
      marcas.push({ dia: r.data_recebimento, marca: noDia && semDesvio ? 'recebida' : 'com_desvio', erva, kg: r.kg_fresco,
        titulo: `Recebidos ${formatarKg(r.kg_fresco)} de ${erva} (${previsto})${desvios ? `: ${desvios}` : ''}` });
    }
    if (!c.recebimentos.some((r) => r.data_recebimento === c.data_prevista)) {
      const dias = c.recebimentos.map((r) => formatarData(r.data_recebimento)).join(', ');
      marcas.push({ dia: c.data_prevista, marca: 'previsto_entregue', erva, kg: c.kg_previsto ?? '0',
        titulo: `${erva}: ${previsto}, entregue em ${dias}` });
    }
  }
  return marcas;
}

/**
 * Calendário do período: semanas de segunda a domingo; em cada dia, o plano que
 * vale, o que cada secador seca e as chegadas de erva fresca.
 */
export default function CalendarioCronograma({ dados }: { dados: CronogramaT }) {
  // Semanas inteiras: da segunda antes de `de` ao domingo depois de `ate`
  const primeiro = utc(dados.de) - diaSemana(dados.de) * DIA_MS;
  const ultimo = utc(dados.ate) + (6 - diaSemana(dados.ate)) * DIA_MS;
  const dias: string[] = [];
  for (let t = primeiro; t <= ultimo; t += DIA_MS) dias.push(iso(t));

  const ervas = [...new Set(dados.alocacoes.map((a) => a.erva))].sort();
  const cor = (erva: string) => CORES_ERVA[ervas.indexOf(erva) % CORES_ERVA.length];

  const planoDoDia = (d: string) => dados.vigencia.find((t) => t.inicio <= d && d <= t.fim);
  // Secagem do dia somada por secador × erva (cada alocação é um lote/demanda)
  const secagem = (d: string) => {
    const soma = new Map<string, { secador: string; erva: string; kg: number }>();
    dados.alocacoes
      .filter((a) => a.dia === d)
      .forEach((a) => {
        const chave = `${a.secador}|${a.erva}`;
        const item = soma.get(chave) ?? { secador: a.secador, erva: a.erva, kg: 0 };
        item.kg += Number(a.kg_fresco);
        soma.set(chave, item);
      });
    return [...soma.values()].sort((a, b) => a.secador.localeCompare(b.secador));
  };
  const marcas = marcasDeChegada(dados.chegadas);
  const chegadas = (d: string) => marcas.filter((m) => m.dia === d);

  return (
    <div>
      {/* Cabeçalho dos dias da semana (só no computador) */}
      <div className="mb-1.5 hidden grid-cols-7 gap-1.5 md:grid">
        {DIAS_SEMANA.map((d) => (
          <div key={d} className="px-1 text-center text-xs font-semibold uppercase tracking-wide text-suave">{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-1.5 md:grid-cols-7">
        {dias.map((d) => {
          const fora = d < dados.de || d > dados.ate;
          const hoje = d === dados.hoje;
          const plano = planoDoDia(d);
          const itens = secagem(d);
          const cheg = chegadas(d);
          const vazio = itens.length === 0 && cheg.length === 0;
          return (
            <div
              key={d}
              // No celular a agenda mostra só os dias do período que têm algo
              className={`min-h-28 flex-col gap-1 rounded-lg border p-1.5 transition-shadow duration-200 hover:shadow-suave ${
                fora ? 'hidden border-transparent bg-fundo/40 opacity-50 md:flex' : vazio ? 'hidden bg-white md:flex' : 'flex bg-white'
              } ${hoje ? 'border-verde-600 ring-2 ring-lima-500/40' : 'border-borda'}`}
            >
              <div className="flex items-center justify-between gap-1 px-0.5">
                <span className={`text-xs font-semibold ${hoje ? 'text-verde-700' : 'text-tinta'}`}>
                  <span className="md:hidden">{DIAS_SEMANA[diaSemana(d)]}, </span>
                  {d.slice(8, 10)}/{d.slice(5, 7)}
                  {hoje && <span className="ml-1 rounded bg-verde-700 px-1 text-[10px] text-white">hoje</span>}
                </span>
                {plano && (
                  <span title={`Vale o plano v${plano.versao}`} className="rounded bg-verde-100 px-1.5 text-[10px] font-bold text-verde-700">
                    v{plano.versao}
                  </span>
                )}
              </div>
              {itens.map((i) => (
                <div
                  key={`${i.secador}-${i.erva}`}
                  title={`${i.secador}: ${i.erva}, ${formatarKg(i.kg)} de fresco`}
                  className="rounded-md px-1.5 py-1 text-[11px] leading-tight text-white shadow-suave transition-transform duration-200 hover:-translate-y-px"
                  style={{ backgroundColor: cor(i.erva) }}
                >
                  <b className="block truncate">{i.secador} · {i.erva}</b>
                  <span className="opacity-90">{formatarKg(i.kg)}</span>
                </div>
              ))}
              {cheg.map((m, k) => (
                <div
                  key={`c${k}`}
                  title={m.titulo}
                  data-marca={m.marca}
                  className={`flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] ${COR_MARCA[m.marca]}`}
                >
                  <Truck aria-hidden="true" className="size-3 shrink-0" />
                  <span className="truncate">
                    {m.erva} {formatarKg(m.kg)}
                  </span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {/* No celular os dias vazios somem; sem nenhum dia com conteúdo, avisa */}
      {dados.alocacoes.length === 0 && dados.chegadas.length === 0 && (
        <p className="text-center text-sm text-suave md:hidden">Nenhuma secagem ou chegada no período.</p>
      )}
      <Legenda
        itens={[
          ...ervas.map((erva, i) => ({
            amostra: <span className="block size-3 rounded-sm" style={{ backgroundColor: cor(erva) }} />,
            rotulo: erva,
            descricao: i === 0 ? 'cada bloco: secador · erva · kg de fresco' : undefined,
          })),
          { amostra: 'bg-verde-100', rotulo: 'v1, v2…', descricao: 'plano aprovado que vale no dia' },
          { amostra: 'border border-borda bg-white', rotulo: 'Caminhão', descricao: 'chegada prevista, ainda não recebida' },
          { amostra: 'bg-verde-50 border border-verde-600/40', rotulo: 'Verde', descricao: 'recebida no dia e no kg previstos' },
          { amostra: 'bg-amber-50 border border-amber-300', rotulo: 'Âmbar', descricao: 'recebida em outro dia ou com outro kg' },
          { amostra: 'bg-blue-50 border border-blue-200', rotulo: 'Azul', descricao: 'recebida sem previsão' },
          { amostra: 'bg-red-50 border border-red-300', rotulo: 'Vermelha', descricao: 'passou do dia previsto e não chegou' },
          { amostra: 'border border-dashed border-borda bg-white', rotulo: 'Tracejada', descricao: 'dia previsto de uma entrega feita em outro dia' },
        ]}
      />
    </div>
  );
}
