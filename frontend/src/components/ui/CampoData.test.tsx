import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Input } from './Input';

/** Campo controlado como nas telas: guarda o ISO e avisa cada mudança. */
function Campo({ inicial = '', aoMudar = () => {}, ...props }: { inicial?: string; aoMudar?: (v: string) => void; min?: string; max?: string; required?: boolean }) {
  const [valor, setValor] = useState(inicial);
  return (
    <form>
      <Input
        label="Prazo"
        type="date"
        value={valor}
        onChange={(e) => {
          setValor(e.target.value);
          aoMudar(e.target.value);
        }}
        {...props}
      />
      <span data-testid="iso">{valor}</span>
    </form>
  );
}

describe('CampoData (Input type="date")', () => {
  it('mostra DD/MM/AAAA, mas a tela recebe ISO', async () => {
    const usuario = userEvent.setup();
    render(<Campo inicial="2026-12-01" />);

    const campo = screen.getByLabelText('Prazo');
    expect(campo).toHaveValue('01/12/2026');
    expect(campo).toHaveAttribute('placeholder', 'DD/MM/AAAA');

    await usuario.clear(campo);
    await usuario.type(campo, '25122026'); // as barras entram sozinhas
    expect(campo).toHaveValue('25/12/2026');
    expect(screen.getByTestId('iso')).toHaveTextContent('2026-12-25');
  });

  it('data incompleta ou inexistente não chega à tela e bloqueia o envio em português', async () => {
    const usuario = userEvent.setup();
    const aoMudar = vi.fn();
    render(<Campo aoMudar={aoMudar} />);
    const campo = screen.getByLabelText('Prazo') as HTMLInputElement;

    await usuario.type(campo, '31/02/2026');
    expect(aoMudar).not.toHaveBeenCalled();
    expect(campo.validationMessage).toBe('Informe uma data completa e válida, no formato DD/MM/AAAA.');

    await usuario.clear(campo);
    expect(aoMudar).toHaveBeenLastCalledWith('');
  });

  it('fora de min/max: mensagem com a data em DD/MM/AAAA', async () => {
    const usuario = userEvent.setup();
    render(<Campo min="2026-12-01" max="2026-12-31" />);
    const campo = screen.getByLabelText('Prazo') as HTMLInputElement;

    await usuario.type(campo, '30/11/2026');
    expect(campo.validationMessage).toBe('Informe uma data a partir de 01/12/2026.');
  });

  it('calendário em português, de segunda a domingo, respeitando min', async () => {
    const usuario = userEvent.setup();
    render(<Campo inicial="2026-12-10" min="2026-12-07" />);

    await usuario.click(screen.getByRole('button', { name: 'Abrir calendário de Prazo' }));
    expect(screen.getByText('Dezembro de 2026')).toBeInTheDocument();
    expect(screen.getAllByText(/^(Seg|Ter|Qua|Qui|Sex|Sáb|Dom)$/).map((d) => d.textContent)).toEqual([
      'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom',
    ]);
    expect(screen.getByRole('button', { name: '06/12/2026' })).toBeDisabled();

    await usuario.click(screen.getByRole('button', { name: '15/12/2026' }));
    expect(screen.getByLabelText('Prazo')).toHaveValue('15/12/2026');
    expect(screen.getByTestId('iso')).toHaveTextContent('2026-12-15');
    expect(screen.queryByText('Dezembro de 2026')).not.toBeInTheDocument();
  });

  it('calendário fica no <body>: card com overflow-hidden não o corta nem o esconde', async () => {
    const usuario = userEvent.setup();
    render(
      <div data-testid="card" className="relative overflow-hidden">
        <Campo inicial="2026-12-10" />
      </div>
    );

    await usuario.click(screen.getByRole('button', { name: 'Abrir calendário de Prazo' }));
    const calendario = screen.getByRole('dialog', { name: 'Calendário' });
    expect(calendario.parentElement).toBe(document.body);
    expect(screen.getByTestId('card')).not.toContainElement(calendario);
    expect(calendario).toHaveClass('fixed', 'z-[60]');

    // Clicar num dia (fora do card, no <body>) escolhe; não conta como clique fora
    await usuario.click(screen.getByRole('button', { name: '11/12/2026' }));
    expect(screen.getByLabelText('Prazo')).toHaveValue('11/12/2026');
  });

  it('valor trocado pela tela (ex.: atalho de período) aparece no campo', async () => {
    function ComAtalho() {
      const [valor, setValor] = useState('2026-12-01');
      return (
        <>
          <Input label="De" type="date" value={valor} onChange={(e) => setValor(e.target.value)} />
          <button onClick={() => setValor('2027-01-15')}>atalho</button>
        </>
      );
    }
    const usuario = userEvent.setup();
    render(<ComAtalho />);

    await usuario.click(screen.getByText('atalho'));
    expect(screen.getByLabelText('De')).toHaveValue('15/01/2027');
  });
});
