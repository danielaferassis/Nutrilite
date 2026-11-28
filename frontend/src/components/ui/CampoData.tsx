import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { ChangeEvent, InputHTMLAttributes, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Campo de data em DD/MM/AAAA, com calendário em português.
 *
 * O <input type="date"> nativo segue o idioma do navegador (o Chrome ignora o
 * lang="pt-BR" da página) e aparece em inglês, MM/DD/YYYY. Este campo mostra
 * sempre DD/MM/AAAA, mas conversa com a tela em ISO (YYYY-MM-DD), como o nativo:
 * `value` e `onChange(e.target.value)` continuam iguais nas telas.
 *
 * - Digitar: só números; as barras entram sozinhas. A data só é enviada à tela
 *   quando está completa e válida; incompleta ou fora de min/max bloqueia o envio
 *   do formulário com a mensagem em português.
 * - Calendário: botão ao lado; semana de segunda a domingo; dias fora de min/max
 *   ficam desabilitados. Ele é desenhado no <body> (portal), com posição fixa
 *   calculada a partir do campo: assim não é cortado por card com overflow-hidden
 *   nem fica atrás de outros cards, e fica acima das janelas (z-40/z-50).
 */

const LARGURA_CALENDARIO = 288; // w-72
const MARGEM = 8; // distância mínima da borda da tela

const MESES = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];
const DIAS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

const doisDigitos = (n: number) => String(n).padStart(2, '0');
const isoDe = (ano: number, mes: number, dia: number) => `${ano}-${doisDigitos(mes + 1)}-${doisDigitos(dia)}`;

/** "2026-12-01" → "01/12/2026"; vazio → "". */
const paraTexto = (iso: string) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');

/** Só os dígitos, com as barras no lugar: "0112" → "01/12". */
const mascarar = (texto: string) => {
  const d = texto.replace(/\D/g, '').slice(0, 8);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4, 8)].filter(Boolean).join('/');
};

/** "01/12/2026" → "2026-12-01"; incompleta ou inexistente (31/02) → null. */
const paraIso = (texto: string): string | null => {
  const achado = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(texto);
  if (!achado) return null;
  const [dia, mes, ano] = [Number(achado[1]), Number(achado[2]) - 1, Number(achado[3])];
  const data = new Date(ano, mes, dia);
  const existe = data.getFullYear() === ano && data.getMonth() === mes && data.getDate() === dia;
  return existe && ano >= 1000 ? isoDe(ano, mes, dia) : null;
};

const hojeIsoLocal = () => {
  const d = new Date();
  return isoDe(d.getFullYear(), d.getMonth(), d.getDate());
};

export interface CampoDataProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'type'> {
  label?: string;
  error?: string;
  ajuda?: string;
  /** ISO (YYYY-MM-DD) ou "". */
  value?: string;
  min?: string;
  max?: string;
}

export function CampoData({
  label, error, ajuda, id, value = '', onChange, min, max, required, disabled, className = '', placeholder, ...resto
}: CampoDataProps) {
  const automatico = useId();
  const campoId = id || (label ? label.toLowerCase().replace(/\s+/g, '-') : automatico);
  const [texto, setTexto] = useState(paraTexto(value));
  const [aberto, setAberto] = useState(false);
  // Mês mostrado no calendário (ano, mês 0–11)
  const base = value || hojeIsoLocal();
  const [visto, setVisto] = useState({ ano: Number(base.slice(0, 4)), mes: Number(base.slice(5, 7)) - 1 });
  const campo = useRef<HTMLInputElement>(null);
  const caixa = useRef<HTMLDivElement>(null);
  const calendario = useRef<HTMLDivElement>(null);
  const [posicao, setPosicao] = useState({ top: 0, left: 0 });

  // A tela mudou o valor (ex.: atalho de período, abrir para editar): mostra o novo
  useEffect(() => {
    if (paraIso(texto) !== (value || null)) setTexto(paraTexto(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // Mensagem em português quando o texto não é uma data aceita (bloqueia o envio)
  useEffect(() => {
    const iso = paraIso(texto);
    let mensagem = '';
    if (texto && !iso) mensagem = 'Informe uma data completa e válida, no formato DD/MM/AAAA.';
    else if (iso && min && iso < min) mensagem = `Informe uma data a partir de ${paraTexto(min)}.`;
    else if (iso && max && iso > max) mensagem = `Informe uma data até ${paraTexto(max)}.`;
    campo.current?.setCustomValidity(mensagem);
  }, [texto, min, max]);

  // Fecha o calendário ao clicar fora (do campo e do calendário, que está no <body>)
  useEffect(() => {
    if (!aberto) return;
    const fora = (e: MouseEvent) => {
      const alvo = e.target as Node;
      if (!caixa.current?.contains(alvo) && !calendario.current?.contains(alvo)) setAberto(false);
    };
    document.addEventListener('mousedown', fora);
    return () => document.removeEventListener('mousedown', fora);
  }, [aberto]);

  // Posição fixa logo abaixo do campo (ou acima, se não couber), acompanhando rolagem e redimensionamento
  useLayoutEffect(() => {
    if (!aberto) return;
    const posicionar = () => {
      const caixaCampo = campo.current?.getBoundingClientRect();
      if (!caixaCampo) return;
      // Altura real do calendário (5 ou 6 semanas); o portal já está no DOM aqui
      const altura = calendario.current?.offsetHeight ?? 340;
      const abaixo = caixaCampo.bottom + 4;
      const acima = caixaCampo.top - 4 - altura;
      let top = abaixo + altura <= window.innerHeight - MARGEM ? abaixo : acima >= MARGEM ? acima : abaixo;
      // Tela baixa demais para os dois lados: fica inteiro dentro da tela (mesmo cobrindo o campo)
      top = Math.max(MARGEM, Math.min(top, window.innerHeight - altura - MARGEM));
      const left = Math.max(MARGEM, Math.min(caixaCampo.left, window.innerWidth - LARGURA_CALENDARIO - MARGEM));
      setPosicao({ top, left });
    };
    posicionar();
    window.addEventListener('scroll', posicionar, true); // true: também a rolagem de janelas e tabelas
    window.addEventListener('resize', posicionar);
    return () => {
      window.removeEventListener('scroll', posicionar, true);
      window.removeEventListener('resize', posicionar);
    };
  }, [aberto, visto]);

  // A tela recebe o ISO como se viesse do input nativo (só `target.value` é usado)
  const enviar = (iso: string) => onChange?.({ target: { value: iso } } as ChangeEvent<HTMLInputElement>);

  const digitar = (e: ChangeEvent<HTMLInputElement>) => {
    const novo = mascarar(e.target.value);
    setTexto(novo);
    if (novo === '') enviar('');
    else {
      const iso = paraIso(novo);
      if (iso) enviar(iso);
    }
  };

  const abrir = () => {
    const ref = paraIso(texto) || value || hojeIsoLocal();
    setVisto({ ano: Number(ref.slice(0, 4)), mes: Number(ref.slice(5, 7)) - 1 });
    setAberto(!aberto);
  };

  const escolher = (iso: string) => {
    setTexto(paraTexto(iso));
    enviar(iso);
    setAberto(false);
    campo.current?.focus();
  };

  const mudarMes = (delta: number) => {
    const d = new Date(visto.ano, visto.mes + delta, 1);
    setVisto({ ano: d.getFullYear(), mes: d.getMonth() });
  };

  // Grade do mês: começa na segunda-feira
  const primeiro = new Date(visto.ano, visto.mes, 1);
  const vazios = (primeiro.getDay() + 6) % 7;
  const diasNoMes = new Date(visto.ano, visto.mes + 1, 0).getDate();
  const selecionado = paraIso(texto) || value;
  const hoje = hojeIsoLocal();

  return (
    <div className="relative flex w-full flex-col gap-1" ref={caixa}>
      {label && (
        <label htmlFor={campoId} className="text-sm font-medium text-tinta">
          {label}
        </label>
      )}
      <div className="relative">
        <input
          {...resto}
          ref={campo}
          id={campoId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder={placeholder ?? 'DD/MM/AAAA'}
          maxLength={10}
          value={texto}
          onChange={digitar}
          onKeyDown={(e) => e.key === 'Escape' && setAberto(false)}
          // Vazio e obrigatório: a mensagem do navegador viria no idioma dele
          onInvalid={(e) => {
            if (!texto) e.currentTarget.setCustomValidity('Preencha este campo.');
          }}
          required={required}
          disabled={disabled}
          min={min}
          max={max}
          aria-invalid={!!error}
          aria-describedby={error ? `${campoId}-error` : ajuda ? `${campoId}-ajuda` : undefined}
          className={`w-full rounded-lg border bg-white py-2 pl-3 pr-10 text-sm text-tinta shadow-suave transition-all duration-200
            placeholder:text-suave/70 focus:outline-none focus:ring-2
            disabled:cursor-not-allowed disabled:bg-fundo disabled:text-suave
            ${error ? 'border-red-500 focus:ring-red-500/40' : 'border-borda hover:border-cinza focus:border-verde-700 focus:ring-lima-500/60'}
            ${className}`}
        />
        <button
          type="button"
          onClick={abrir}
          disabled={disabled}
          aria-label={`Abrir calendário${label ? ` de ${label}` : ''}`}
          aria-expanded={aberto}
          className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-lg text-suave hover:text-verde-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <CalendarDays aria-hidden="true" className="size-4" />
        </button>
      </div>

      {aberto && createPortal(
        <div
          ref={calendario}
          role="dialog"
          aria-label="Calendário"
          onKeyDown={(e) => e.key === 'Escape' && setAberto(false)}
          style={{ top: posicao.top, left: posicao.left }}
          className="fixed z-[60] w-72 rounded-xl border border-borda bg-white p-3 shadow-lg"
        >
          <div className="mb-2 flex items-center justify-between">
            <button type="button" onClick={() => mudarMes(-1)} aria-label="Mês anterior" className="rounded-md p-1 text-suave hover:bg-fundo hover:text-tinta">
              <ChevronLeft aria-hidden="true" className="size-4" />
            </button>
            {/* "Novembro de 2026": só a primeira letra maiúscula (capitalize faria "De") */}
            <span className="text-sm font-semibold text-tinta">
              {MESES[visto.mes][0].toUpperCase() + MESES[visto.mes].slice(1)} de {visto.ano}
            </span>
            <button type="button" onClick={() => mudarMes(1)} aria-label="Próximo mês" className="rounded-md p-1 text-suave hover:bg-fundo hover:text-tinta">
              <ChevronRight aria-hidden="true" className="size-4" />
            </button>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center">
            {DIAS.map((d) => (
              <span key={d} className="py-1 text-[11px] font-semibold uppercase text-suave">{d}</span>
            ))}
            {Array.from({ length: vazios }, (_, i) => <span key={`v${i}`} />)}
            {Array.from({ length: diasNoMes }, (_, i) => {
              const iso = isoDe(visto.ano, visto.mes, i + 1);
              const fora = (!!min && iso < min) || (!!max && iso > max);
              const ativo = iso === selecionado;
              return (
                <button
                  key={iso}
                  type="button"
                  disabled={fora}
                  onClick={() => escolher(iso)}
                  aria-label={paraTexto(iso)}
                  aria-pressed={ativo}
                  className={`rounded-md py-1.5 text-xs transition-colors ${
                    ativo
                      ? 'bg-verde-700 font-semibold text-white'
                      : fora
                        ? 'cursor-not-allowed text-suave/40'
                        : `text-tinta hover:bg-verde-50 ${iso === hoje ? 'ring-1 ring-inset ring-verde-600' : ''}`
                  }`}
                >
                  {i + 1}
                </button>
              );
            })}
          </div>
          <div className="mt-2 flex justify-between border-t border-borda pt-2 text-xs">
            <button
              type="button"
              onClick={() => escolher(hoje)}
              disabled={(!!min && hoje < min) || (!!max && hoje > max)}
              className="font-semibold text-verde-700 hover:underline disabled:cursor-not-allowed disabled:text-suave/50 disabled:no-underline"
            >
              Hoje
            </button>
            {!required && (
              <button type="button" onClick={() => { setTexto(''); enviar(''); setAberto(false); }} className="text-suave hover:underline">
                Limpar
              </button>
            )}
          </div>
        </div>,
        document.body
      )}

      {error ? (
        <span id={`${campoId}-error`} className="mt-1 text-xs text-red-600">{error}</span>
      ) : ajuda ? (
        <span id={`${campoId}-ajuda`} className="text-xs text-suave">{ajuda}</span>
      ) : null}
    </div>
  );
}
