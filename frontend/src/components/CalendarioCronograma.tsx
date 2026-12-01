import { ArrowRightLeft, CircleCheck, CirclePlus, CircleX, Clock, LucideIcon, TriangleAlert, Wrench } from 'lucide-react';

import { LEGENDA_CORES_ERVA, corDaErva } from '../coresErva';
import { DIAS_SEMANA, formatarData, formatarKg } from '../formatar';
import { Chegada, Cronograma as CronogramaT } from '../tipos';
import { HACHURA_MANUTENCAO, bloqueiosNoDia, tituloBloqueio } from './ResultadoPlano';
import { Legenda } from './ui';

// Datas ISO sem passar pelo fuso do navegador
const utc = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DIA_MS = 86_400_000;
// 0 = segunda … 6 = domingo (mesma convenção do backend)
const diaSemana = (d: string) => (new Date(utc(d)).getUTCDay() + 6) % 7;

type Marca = 'aguardando' | 'atrasada' | 'recebida' | 'com_desvio' | 'nao_prevista' | 'previsto_entregue';

// A cor da chegada é a da erva (escolha do cliente); a situação vem no ícone,
// num selo branco com a cor da situação. Recebida = bloco cheio; ainda não
// recebida = só o contorno na cor da erva; dia previsto de entrega feita em
// outro dia = contorno tracejado.
const SITUACAO: Record<Marca, { icone: LucideIcon; cor: string; rotulo: string; descricao: string }> = {
  recebida: { icone: CircleCheck, cor: 'text-verde-700', rotulo: 'Recebida', descricao: 'no dia e no kg previstos' },
  com_desvio: { icone: TriangleAlert, cor: 'text-amber-600', rotulo: 'Com desvio', descricao: 'recebida em outro dia ou com outro kg' },
  nao_prevista: { icone: CirclePlus, cor: 'text-blue-700', rotulo: 'Não prevista', descricao: 'recebida sem previsão' },
  aguardando: { icone: Clock, cor: 'text-suave', rotulo: 'Aguardando', descricao: 'prevista, ainda não chegou' },
  atrasada: { icone: CircleX, cor: 'text-red-600', rotulo: 'Atrasada', descricao: 'passou do dia previsto e não chegou' },
  previsto_entregue: { icone: ArrowRightLeft, cor: 'text-suave', rotulo: 'Entregue em outro dia', descricao: 'dia previsto; a entrega está no dia real' },
};

const RECEBIDA: Marca[] = ['recebida', 'com_desvio', 'nao_prevista'];

interface MarcaChegada {
  dia: string;
  marca: Marca;
  erva: string;
  codigo: string;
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
        marcas.push({ dia: r.data_recebimento, marca: 'nao_prevista', erva, codigo: c.erva.codigo, kg: r.kg_fresco,
          titulo: `Chegada não prevista de ${erva}: ${formatarKg(r.kg_fresco)}` });
      }
      continue;
    }
    const previsto = `${formatarKg(c.kg_previsto ?? 0)} previstos para ${formatarData(c.data_prevista)}`;
    if (c.recebimentos.length === 0) {
      marcas.push({ dia: c.data_prevista, marca: c.situacao === 'atrasada' ? 'atrasada' : 'aguardando', erva, codigo: c.erva.codigo,
        kg: c.kg_previsto ?? '0', titulo: `Chegada prevista de ${erva}: ${previsto}${c.situacao === 'atrasada' ? ' (não chegou)' : ''}` });
      continue;
    }
    const semDesvio = Number(c.desvio_kg ?? 0) === 0;
    for (const r of c.recebimentos) {
      const noDia = r.data_recebimento === c.data_prevista;
      const desvios = [noDia ? '' : 'em outro dia', semDesvio ? '' : `desvio de ${formatarKg(c.desvio_kg ?? 0)} na previsão`]
        .filter(Boolean).join(', ');
      marcas.push({ dia: r.data_recebimento, marca: noDia && semDesvio ? 'recebida' : 'com_desvio', erva, codigo: c.erva.codigo, kg: r.kg_fresco,
        titulo: `Recebidos ${formatarKg(r.kg_fresco)} de ${erva} (${previsto})${desvios ? `: ${desvios}` : ''}` });
    }
    if (!c.recebimentos.some((r) => r.data_recebimento === c.data_prevista)) {
      const dias = c.recebimentos.map((r) => formatarData(r.data_recebimento)).join(', ');
      marcas.push({ dia: c.data_prevista, marca: 'previsto_entregue', erva, codigo: c.erva.codigo, kg: c.kg_previsto ?? '0',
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
          const parados = bloqueiosNoDia(dados.bloqueios, d);
          const vazio = itens.length === 0 && cheg.length === 0 && parados.length === 0;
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
              {parados.map((b) => (
                <div
                  key={`m${b.secador}`}
                  title={tituloBloqueio(b)}
                  data-manutencao={b.secador}
                  className={`flex items-center gap-1 rounded-md border border-red-300 px-1.5 py-0.5 text-[11px] font-semibold text-red-800 ${HACHURA_MANUTENCAO}`}
                >
                  <Wrench aria-hidden="true" className="size-3 shrink-0" />
                  <span className="truncate">{b.secador} · manutenção</span>
                </div>
              ))}
              {itens.map((i) => (
                <div
                  key={`${i.secador}-${i.erva}`}
                  title={`${i.secador}: ${i.erva}, ${formatarKg(i.kg)} de fresco`}
                  className="rounded-md px-1.5 py-1 text-[11px] leading-tight shadow-suave transition-transform duration-200 hover:-translate-y-px"
                  style={{ backgroundColor: corDaErva(i.erva).fundo, color: corDaErva(i.erva).texto }}
                >
                  <b className="block truncate">{i.secador} · {i.erva}</b>
                  <span className="opacity-90">{formatarKg(i.kg)}</span>
                </div>
              ))}
              {cheg.map((m, k) => {
                const cor = corDaErva(m.erva, m.codigo);
                const situacao = SITUACAO[m.marca];
                const Icone = situacao.icone;
                const cheia = RECEBIDA.includes(m.marca);
                return (
                  <div
                    key={`c${k}`}
                    title={`${situacao.rotulo}. ${m.titulo}`}
                    data-marca={m.marca}
                    className={`flex items-center gap-1 rounded-md border-2 px-1 py-0.5 text-[11px] font-medium ${
                      m.marca === 'previsto_entregue' ? 'border-dashed opacity-75' : ''
                    }`}
                    style={{
                      borderColor: cor.fundo,
                      backgroundColor: cheia ? cor.fundo : '#ffffff',
                      color: cheia ? cor.texto : '#1c1b18',
                    }}
                  >
                    <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-white">
                      <Icone aria-label={situacao.rotulo} className={`size-3.5 ${situacao.cor}`} />
                    </span>
                    <span className="truncate">
                      {m.erva} {formatarKg(m.kg)}
                    </span>
                  </div>
                );
              })}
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
          // Uma cor por erva, na secagem e nas chegadas; a situação da chegada vem no ícone
          ...LEGENDA_CORES_ERVA.map(({ rotulo, cor }, i) => ({
            amostra: <span className="block size-3 rounded-sm" style={{ backgroundColor: cor.fundo }} />,
            rotulo,
            descricao: i === 0 ? 'secagem (secador · erva · kg) e chegadas da erva' : undefined,
          })),
          { amostra: 'border-2 border-cinza bg-white', rotulo: 'Chegada só no contorno', descricao: 'ainda não chegou (cheia = recebida)' },
          { amostra: 'bg-verde-100', rotulo: 'v1, v2…', descricao: 'plano aprovado que vale no dia' },
          { amostra: `border border-red-300 ${HACHURA_MANUTENCAO}`, rotulo: 'Manutenção', descricao: 'secador parado no dia' },
          ...Object.values(SITUACAO).map(({ icone: Icone, cor, rotulo, descricao }) => ({
            amostra: <Icone className={`size-3.5 ${cor}`} />,
            rotulo,
            descricao,
          })),
        ]}
      />
    </div>
  );
}
