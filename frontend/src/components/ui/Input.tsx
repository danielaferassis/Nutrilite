import { InputHTMLAttributes, forwardRef } from 'react';

import { CampoData } from './CampoData';
import { PADRAO_EMAIL, useValidacaoPt } from './validacao';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  /** Texto de apoio abaixo do campo (some quando há erro). */
  ajuda?: string;
}

// Utilização do forwardRef para permitir a integração fluída com bibliotecas de formulários (ex: React Hook Form)
const InputTexto = forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, ajuda, className = '', id, onInvalid, onInput, ...props }, ref) => {
    const inputId = id || (label ? label.toLowerCase().replace(/\s+/g, '-') : undefined);
    const validacao = useValidacaoPt(ref, props.value ?? props.checked);
    const pattern = props.pattern ?? (props.type === 'email' ? PADRAO_EMAIL : undefined);

    return (
      <div className="w-full flex flex-col gap-1">
        {label && (
          <label 
            htmlFor={inputId} 
            className="text-sm font-medium text-tinta"
          >
            {label}
          </label>
        )}
        <input
          id={inputId}
          className={`
            w-full px-3 py-2 border rounded-lg text-sm text-tinta bg-white shadow-suave transition-all duration-200
            placeholder:text-suave/70 focus:outline-none focus:ring-2
            disabled:bg-fundo disabled:text-suave disabled:cursor-not-allowed
            ${error
              ? 'border-red-500 focus:ring-red-500/40'
              : 'border-borda focus:ring-lima-500/60 focus:border-verde-700 hover:border-cinza'
            }
            ${className}
          `}
          aria-invalid={!!error}
          aria-describedby={error ? `${inputId}-error` : ajuda ? `${inputId}-ajuda` : undefined}
          {...props}
          ref={validacao.ref}
          pattern={pattern}
          onInvalid={(e) => {
            validacao.aoInvalidar(e);
            onInvalid?.(e);
          }}
          onInput={(e) => {
            validacao.aoDigitar(e);
            onInput?.(e);
          }}
        />
        {error ? (
          <span id={`${inputId}-error`} className="text-xs text-red-600 mt-1">
            {error}
          </span>
        ) : ajuda ? (
          <span id={`${inputId}-ajuda`} className="text-xs text-suave">
            {ajuda}
          </span>
        ) : null}
      </div>
    );
  }
);

InputTexto.displayName = 'InputTexto';

/**
 * Campo de formulário. `type="date"` vira o CampoData (DD/MM/AAAA, calendário em
 * português): o date nativo segue o idioma do navegador e aparecia em inglês.
 * O valor continua em ISO (YYYY-MM-DD) para a tela.
 */
export const Input = forwardRef<HTMLInputElement, InputProps>(({ type, value, min, max, ...props }, ref) =>
  type === 'date' ? (
    <CampoData
      {...props}
      value={typeof value === 'string' ? value : ''}
      min={min === undefined ? undefined : String(min)}
      max={max === undefined ? undefined : String(max)}
    />
  ) : (
    <InputTexto ref={ref} type={type} value={value} min={min} max={max} {...props} />
  )
);

Input.displayName = 'Input';