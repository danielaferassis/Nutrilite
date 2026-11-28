import { Estagio, Origem, SituacaoChegada, StatusPlano, TipoPendencia } from './tipos';

/** "2026-12-01" → "01/12/2026". Sem `new Date`, que desloca o dia pelo fuso. */
export const formatarData = (iso: string) => {
  const [ano, mes, dia] = iso.slice(0, 10).split('-');
  return `${dia}/${mes}/${ano}`;
};

export const formatarDataHora = (iso: string) => new Date(iso).toLocaleString('pt-BR');

export const formatarNumero = (valor: number | string, casas = 1) =>
  Number(valor).toLocaleString('pt-BR', { maximumFractionDigits: casas });

export const formatarKg = (valor: number | string) => `${formatarNumero(valor)} kg`;

export const formatarHoras = (valor: number | string) => `${formatarNumero(valor)} h`;

/** Percentual do backend; null = não aplicável (denominador zero ou dado ausente), nunca 0%. */
export const formatarPct = (valor: number | null) => (valor === null ? 'n/a' : `${formatarNumero(valor)}%`);

const isoLocal = (data: Date) => {
  const mes = String(data.getMonth() + 1).padStart(2, '0');
  const dia = String(data.getDate()).padStart(2, '0');
  return `${data.getFullYear()}-${mes}-${dia}`;
};

/** Data local de hoje em ISO (yyyy-mm-dd), somando `dias`. */
export const hojeIso = (dias = 0) => {
  const data = new Date();
  data.setDate(data.getDate() + dias);
  return isoLocal(data);
};

export const ROTULO_ESTAGIO: Record<Estagio, string> = {
  fresco: 'Fresco',
  desidratado: 'Desidratado',
  moido: 'Moído',
};

export const ROTULO_ORIGEM: Record<Origem, string> = {
  fazenda_propria: 'Fazenda Própria',
  procompete: 'Procompete',
  pd: 'P&D',
};

export const ROTULO_STATUS: Record<StatusPlano, string> = {
  rascunho: 'Rascunho',
  aprovado: 'Aprovado',
  substituido: 'Substituído',
};

export const ROTULO_PENDENCIA: Record<TipoPendencia, string> = {
  param_ausente: 'Parâmetro ausente',
  capacidade_excedida: 'Capacidade excedida',
  atraso: 'Atraso',
  saldo_nao_alocado: 'Falta de oferta',
};

// date.weekday() do Python: 0 = segunda … 6 = domingo
export const DIAS_SEMANA = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

export const ROTULO_SITUACAO: Record<SituacaoChegada, string> = {
  aberta: 'Aberta',
  em_andamento: 'Em andamento',
  cumprida: 'Cumprida',
  fora_da_previsao: 'Fora da previsão',
  nao_prevista: 'Não prevista',
};

/** Segunda-feira (yyyy-mm-dd) da semana de `iso`, sem `new Date(iso)` (que desloca pelo fuso). */
export const segundaDaSemana = (iso: string) => {
  const [ano, mes, dia] = iso.slice(0, 10).split('-').map(Number);
  const data = new Date(ano, mes - 1, dia);
  data.setDate(data.getDate() - ((data.getDay() + 6) % 7)); // getDay: 0 = domingo
  return isoLocal(data);
};

/** Soma `dias` a uma data ISO (yyyy-mm-dd). */
export const somarDias = (iso: string, dias: number) => {
  const [ano, mes, dia] = iso.slice(0, 10).split('-').map(Number);
  return isoLocal(new Date(ano, mes - 1, dia + dias));
};

/** "30/11 a 06/12/2026" para a semana que começa em `segunda`. */
export const formatarSemana = (segunda: string) => {
  const fim = somarDias(segunda, 6);
  return `${formatarData(segunda).slice(0, 5)} a ${formatarData(fim)}`;
};

/** Planos aprovados que um novo aprovado vai substituir, ao menos em parte (horizontes que se cruzam). */
export const sobrepostos = <T extends { inicio: string; fim: string }>(novo: T, aprovados: T[]) =>
  aprovados.filter((p) => p !== novo && p.inicio <= novo.fim && p.fim >= novo.inicio);

/**
 * Dias de `anterior` que o `novo` tira de vigor: o novo só vale nos dias que cobre.
 * `null` = o anterior inteiro fica dentro do novo (substituição completa).
 */
export const diasSubstituidos = (
  novo: { inicio: string; fim: string },
  anterior: { inicio: string; fim: string }
): { de: string; ate: string } | null => {
  if (novo.inicio <= anterior.inicio && novo.fim >= anterior.fim) return null;
  return {
    de: novo.inicio > anterior.inicio ? novo.inicio : anterior.inicio,
    ate: novo.fim < anterior.fim ? novo.fim : anterior.fim,
  };
};
