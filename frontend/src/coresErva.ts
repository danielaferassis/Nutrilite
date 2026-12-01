/**
 * Cores fixas por erva, definidas pelo cliente para as chegadas de erva fresca.
 * A erva é reconhecida pelo nome ou pelo código (sem acento, sem caixa, pela
 * primeira palavra): "Agrião"/"AGRIAO", "Picão-preto"/"PICAO"…
 */

export interface CorErva {
  fundo: string;
  /** Cor do texto sobre o fundo (contraste). */
  texto: string;
}

const ESCURO = '#1c1b18';
const CLARO = '#ffffff';

const CORES: Record<string, CorErva> = {
  agriao: { fundo: '#81BF4D', texto: ESCURO },
  camomila: { fundo: '#FF9900', texto: ESCURO },
  salsa: { fundo: '#275317', texto: CLARO },
  picao: { fundo: '#000000', texto: CLARO },
};

/** Ervas fora da lista do cliente (ex.: fibra de acerola). */
export const COR_OUTRA_ERVA: CorErva = { fundo: '#6b6860', texto: CLARO };

/** Para a legenda: as ervas com cor definida, na ordem do cliente. */
export const LEGENDA_CORES_ERVA: { rotulo: string; cor: CorErva }[] = [
  { rotulo: 'Agrião', cor: CORES.agriao },
  { rotulo: 'Camomila', cor: CORES.camomila },
  { rotulo: 'Salsa', cor: CORES.salsa },
  { rotulo: 'Picão-preto', cor: CORES.picao },
  { rotulo: 'Outras', cor: COR_OUTRA_ERVA },
];

const chave = (texto: string) =>
  texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[\s\-_]+/)
    .filter(Boolean)[0] ?? '';

/** Cor da erva pelo nome ou código; erva sem cor definida fica cinza. */
export function corDaErva(...nomes: string[]): CorErva {
  for (const nome of nomes) {
    const cor = CORES[chave(nome)];
    if (cor) return cor;
  }
  return COR_OUTRA_ERVA;
}
