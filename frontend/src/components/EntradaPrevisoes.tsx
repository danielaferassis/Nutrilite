import { CalendarClock, ListChecks, Lock, Pencil, Plus, Scale, Sprout, Trash2 } from 'lucide-react';
import { FormEvent, useState } from 'react';

import { apiFetch, query } from '../api';
import { camposAlterados } from '../edicao';
import { useFeedback } from '../feedback';
import { ROTULO_ORIGEM, formatarData, formatarKg, formatarSemana, hojeIso, segundaDaSemana, somarDias } from '../formatar';
import { useApi } from '../hooks';
import { logger } from '../logger';
import { useSessao } from '../sessao';
import { Erva, Origem, Previsao } from '../tipos';
import ImportacaoPrevisoes from './ImportacaoPrevisoes';
import {
  Alerta,
  Button,
  CabecalhoCard,
  Card,
  Etiqueta,
  Input,
  Janela,
  KpiCard,
  PageHeader,
  Select,
  Tabela,
} from './ui';

const FORM_VAZIO = { erva_id: '', origem: '' as Origem | '', kg_fresco: '', semana: '', observacao: '', motivo: '' };
type FormPrevisao = typeof FORM_VAZIO;

const paraApi = ({ motivo, ...form }: FormPrevisao) => ({
  ...form,
  erva_id: Number(form.erva_id),
  observacao: form.observacao.trim() || null,
});

const paraForm = (p: Previsao): FormPrevisao => ({
  erva_id: String(p.erva.id),
  origem: p.origem,
  kg_fresco: p.kg_fresco,
  semana: p.semana,
  observacao: p.observacao ?? '',
  motivo: '',
});

const origemTexto = (p: Previsao) => ROTULO_ORIGEM[p.origem];

/** "Sex, 04/12": dia limite de entrega. */
const sexta = (segunda: string) => `sex ${formatarData(somarDias(segunda, 4)).slice(0, 5)}`;

export default function EntradaPrevisoes() {
  const { sessao, pode } = useSessao();
  const podeGerenciarTodas = pode('previsao.gerenciar');
  const podeCadastrar = pode('previsao.gerenciar', 'previsao.propria');

  // Filtros que vão ao servidor; os filtros por coluna ficam na própria tabela
  const [filtro, setFiltro] = useState({ origem: '', semana_de: '', semana_ate: '' });
  const previsoes = useApi<Previsao[]>(`/previsoes${query(filtro)}`);
  const ervas = useApi<Erva[]>('/ervas');

  const [form, setForm] = useState(FORM_VAZIO);
  // Janela aberta; `editando` null = previsão nova
  const [aberto, setAberto] = useState(false);
  const [editando, setEditando] = useState<Previsao | null>(null);
  const [salvando, setSalvando] = useState(false);
  const feedback = useFeedback();

  const hoje = hojeIso();
  // Previsão só para semana que ainda não começou: a 1ª segunda-feira depois de hoje
  const proximaSegunda = somarDias(segundaDaSemana(hoje), 7);
  // Semana travada (já começou): só o PCP ajusta, e só o kg, com motivo
  const ajustando = editando?.travada ?? false;

  const alterar = (campo: keyof FormPrevisao) => (e: { target: { value: string } }) =>
    setForm({ ...form, [campo]: e.target.value });

  // Qualquer dia escolhido vira a segunda-feira da semana
  const alterarSemana = (e: { target: { value: string } }) =>
    setForm({ ...form, semana: e.target.value ? segundaDaSemana(e.target.value) : '' });

  const fechar = () => {
    setForm(FORM_VAZIO);
    setEditando(null);
    setAberto(false);
  };

  const nova = () => {
    setForm(FORM_VAZIO);
    setEditando(null);
    setAberto(true);
  };

  const editar = (p: Previsao) => {
    setForm(paraForm(p));
    setEditando(p);
    setAberto(true);
  };

  const salvar = async (e: FormEvent) => {
    e.preventDefault();
    setSalvando(true);
    try {
      if (editando === null) {
        await apiFetch('/previsoes', { method: 'POST', body: JSON.stringify(paraApi(form)) });
      } else {
        const corpo = {
          ...camposAlterados(paraApi(form), paraApi(paraForm(editando))),
          ...(ajustando ? { motivo: form.motivo.trim() } : {}),
        };
        await apiFetch(`/previsoes/${editando.id}`, { method: 'PATCH', body: JSON.stringify(corpo) });
      }
      logger.info(editando === null ? 'Previsão cadastrada' : `Previsão ${editando.id} atualizada`);
      const erva = ervas.dados?.find((x) => String(x.id) === form.erva_id)?.nome ?? editando?.erva.nome ?? 'erva';
      const titulo = editando === null ? 'Previsão cadastrada' : ajustando ? `Previsão #${editando.id} ajustada` : `Previsão #${editando.id} atualizada`;
      const mensagem = `${formatarKg(form.kg_fresco)} de ${erva} na semana de ${formatarSemana(form.semana)}. Ela já entra nas próximas simulações.`;
      fechar();
      previsoes.recarregar();
      feedback.sucesso(titulo, mensagem);
    } catch (err) {
      feedback.erro(
        editando === null ? 'Não foi possível cadastrar a previsão' : 'Não foi possível atualizar a previsão',
        err
      );
    } finally {
      setSalvando(false);
    }
  };

  const excluir = async (previsao: Previsao) => {
    const ok = await feedback.confirmar({
      titulo: 'Excluir previsão?',
      mensagem: `Previsão #${previsao.id}: ${formatarKg(previsao.kg_fresco)} de ${previsao.erva.nome} na semana de ${formatarSemana(previsao.semana)}.`,
      rotuloConfirmar: 'Excluir',
      perigo: true,
    });
    if (!ok) return;
    try {
      await apiFetch(`/previsoes/${previsao.id}`, { method: 'DELETE' });
      previsoes.recarregar();
      feedback.sucesso('Previsão excluída', `A previsão #${previsao.id} foi removida.`);
    } catch (err) {
      feedback.erro('Não foi possível excluir a previsão', err);
    }
  };

  // A Fonte fornecedora só altera as próprias; o backend confere de novo
  const podeAlterar = (p: Previsao) =>
    podeGerenciarTodas || (pode('previsao.propria') && p.criado_por.id === sessao?.usuario.id);

  const acoes = (p: Previsao) => {
    if (!podeAlterar(p)) return null;
    if (p.travada) {
      // A semana começou: a previsão é o compromisso da semana. Só o PCP ajusta o kg, com motivo
      return podeGerenciarTodas ? (
        <Button variant="secondary" tamanho="sm" icone={Scale} compacto onClick={() => editar(p)}>Ajustar kg</Button>
      ) : (
        <Etiqueta cor="cinza">Travada</Etiqueta>
      );
    }
    return (
      <>
        <Button variant="secondary" tamanho="sm" icone={Pencil} compacto onClick={() => editar(p)}>Editar</Button>
        <Button variant="secondary" tamanho="sm" icone={Trash2} compacto onClick={() => excluir(p)}>Excluir</Button>
      </>
    );
  };

  // Contagens (não soma kg: ervas diferentes não se somam)
  const lista = previsoes.dados ?? [];
  const abertas = lista.filter((p) => !p.travada).length;
  const travadas = lista.length - abertas;

  return (
    <div className="space-y-6">
      <PageHeader
        secao="Planejamento"
        titulo="Entrada de Previsões"
        ajuda={[
          'Cada previsão é o que um produtor promete entregar numa SEMANA: erva, origem e kg de erva fresca (in natura), sem dia certo.',
          'A previsão pode mudar até o domingo anterior. Na segunda-feira da semana ela trava: a partir daí só o PCP ajusta o kg, com motivo registrado.',
          'O produtor entrega até a sexta-feira. As entregas de cada dia são registradas em Cronograma e Recebimentos; qualquer diferença entre o recebido e o previsto aparece como desvio da semana.',
          'Na simulação, o que ainda não chegou entra na sexta da semana (pior caso para os prazos). Depois da sexta, o que faltou não é mais esperado.',
          'Para trazer o planejamento que hoje está na planilha de acompanhamento, use a importação: você vê o que será criado, alterado e removido antes de confirmar.',
        ]}
        descricao="O que os produtores prometem entregar por semana (fazenda, Procompete, P&D). É a oferta que o Plano de Secagem distribui entre os secadores."
        acoes={
          podeCadastrar && (
            <Button icone={Plus} onClick={nova}>Nova previsão</Button>
          )
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <KpiCard icone={ListChecks} titulo="Previsões listadas" valor={lista.length} detalhe="com os filtros de período e origem" />
        <KpiCard icone={CalendarClock} titulo="Semanas abertas" valor={abertas} detalhe="ainda podem mudar (até o domingo anterior)" />
        <KpiCard icone={Lock} titulo="Semanas travadas" valor={travadas} detalhe="já começaram: só o PCP ajusta, com motivo" />
      </div>

      <Card className={podeGerenciarTodas ? '' : 'bg-fundo'}>
        {podeGerenciarTodas ? (
          <ImportacaoPrevisoes ervas={ervas.dados ?? []} aoImportar={previsoes.recarregar} />
        ) : (
          <div className="p-2 text-center">
            <h3 className="mb-1 font-medium text-tinta">Importar planilha de acompanhamento</h3>
            <p className="text-sm text-suave">A importação da planilha é feita pelo PCP.</p>
          </div>
        )}
      </Card>

      <Card>
        <CabecalhoCard icone={Sprout} titulo="Previsões cadastradas" descricao="O ID é a referência fixa da previsão: não muda quando outra é excluída." />
        <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          <Select label="Origem" value={filtro.origem} onChange={(e) => setFiltro({ ...filtro, origem: e.target.value })}>
            <option value="">Todas</option>
            {Object.entries(ROTULO_ORIGEM).map(([valor, rotulo]) => (
              <option key={valor} value={valor}>{rotulo}</option>
            ))}
          </Select>
          <Input label="Semanas a partir de" type="date" value={filtro.semana_de}
            onChange={(e) => setFiltro({ ...filtro, semana_de: e.target.value })} />
          <Input label="Semanas até" type="date" value={filtro.semana_ate}
            onChange={(e) => setFiltro({ ...filtro, semana_ate: e.target.value })} />
        </div>
        {previsoes.erro && <Alerta>{previsoes.erro}</Alerta>}
        <Tabela
          linhas={lista}
          chave={(p) => p.id}
          carregando={previsoes.carregando}
          vazio="Nenhuma previsão cadastrada."
          porPagina={25}
          acoes={acoes}
          colunas={[
            { titulo: 'ID', valor: (p) => <span className="font-medium text-suave">#{p.id}</span>, texto: (p) => `#${p.id}`, ordenar: (p) => p.id },
            { titulo: 'Matéria-prima', valor: (p) => <span className="font-semibold text-tinta">{p.erva.nome}</span>, texto: (p) => p.erva.nome, filtro: 'opcoes' },
            {
              titulo: 'Origem',
              valor: (p) => (
                <>
                  {origemTexto(p)}
                  {p.talhao && <span className="block text-xs text-suave">{p.talhao}</span>}
                </>
              ),
              texto: origemTexto,
              filtro: 'opcoes',
            },
            {
              titulo: 'Semana',
              valor: (p) => (
                <>
                  {formatarSemana(p.semana)}
                  <span className="block text-xs text-suave">entrega até {sexta(p.semana)}</span>
                </>
              ),
              texto: (p) => formatarSemana(p.semana),
              ordenar: (p) => p.semana,
            },
            {
              titulo: 'Quantidade (fresco)',
              valor: (p) => (
                <>
                  {formatarKg(p.kg_fresco)}
                  {p.ajustes.length > 0 && (
                    <span
                      className="block text-xs text-amber-700"
                      title={p.ajustes
                        .map((a) => `${formatarKg(a.kg_anterior)} → ${formatarKg(a.kg_novo)} por ${a.ajustado_por.nome}: ${a.motivo}`)
                        .join('\n')}
                    >
                      ajustada depois de travar
                    </span>
                  )}
                </>
              ),
              texto: (p) => formatarKg(p.kg_fresco),
              ordenar: (p) => Number(p.kg_fresco),
              alinhar: 'direita',
            },
            {
              titulo: 'Situação',
              valor: (p) => (
                <span className="flex flex-wrap gap-1">
                  {p.travada ? <Etiqueta cor="cinza">Travada</Etiqueta> : <Etiqueta cor="verde">Aberta</Etiqueta>}
                  {p.importada && <Etiqueta cor="azul">Planilha</Etiqueta>}
                </span>
              ),
              texto: (p) => (p.travada ? 'Travada' : 'Aberta'),
              filtro: 'opcoes',
            },
            { titulo: 'Cadastrada por', valor: (p) => p.criado_por.nome, texto: (p) => p.criado_por.nome, filtro: 'opcoes' },
          ]}
        />
      </Card>

      {aberto && (
        <Janela
          titulo={editando === null ? 'Nova previsão semanal' : ajustando ? `Ajustar previsão #${editando.id}` : `Editar previsão #${editando.id}`}
          descricao={
            ajustando
              ? 'A semana já começou: só o kg muda, e o motivo fica registrado. A diferença para o que chegar continua aparecendo como desvio.'
              : 'Quanto o produtor promete entregar na semana, sem dia certo (até a sexta-feira).'
          }
          icone={ajustando ? Scale : Sprout}
          largura="md"
          aoFechar={fechar}
        >
          <form onSubmit={salvar} className="space-y-4">
            <Select id="previsao-erva" label="Matéria-prima" value={form.erva_id} onChange={alterar('erva_id')} required disabled={ajustando}>
              <option value="">Selecione…</option>
              {(ervas.dados ?? []).map((erva) => (
                <option key={erva.id} value={erva.id}>{erva.nome}</option>
              ))}
              {/* A lista só traz ervas ativas; a da previsão em edição pode ter sido desativada */}
              {editando && !ervas.dados?.some((x) => x.id === editando.erva.id) && (
                <option value={editando.erva.id}>{editando.erva.nome} (inativa)</option>
              )}
            </Select>
            <Select id="previsao-origem" label="Origem" value={form.origem} onChange={alterar('origem')} required disabled={ajustando}>
              <option value="">Selecione…</option>
              {Object.entries(ROTULO_ORIGEM).map(([valor, rotulo]) => (
                <option key={valor} value={valor}>{rotulo}</option>
              ))}
            </Select>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input label="Erva fresca na semana (kg)" type="number" min="0.001" step="0.001" placeholder="ex.: 800"
                value={form.kg_fresco} onChange={alterar('kg_fresco')} required />
              <Input
                label="Semana (escolha qualquer dia)"
                type="date"
                min={ajustando ? undefined : proximaSegunda}
                value={form.semana}
                onChange={alterarSemana}
                required
                disabled={ajustando}
                ajuda={form.semana ? `Semana de ${formatarSemana(form.semana)} · entrega até ${sexta(form.semana)}` : 'Só semanas que ainda não começaram'}
              />
            </div>
            {ajustando && (
              <Input id="previsao-motivo" label="Motivo do ajuste" maxLength={500} required placeholder="ex.: produtor avisou de perda na colheita"
                value={form.motivo} onChange={alterar('motivo')} />
            )}
            <Input label="Observação" maxLength={500} value={form.observacao} onChange={alterar('observacao')} />
            <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="secondary" onClick={fechar}>Cancelar</Button>
              <Button type="submit" carregando={salvando}>
                {editando === null ? 'Salvar previsão' : ajustando ? 'Salvar ajuste' : 'Salvar alterações'}
              </Button>
            </div>
          </form>
        </Janela>
      )}
    </div>
  );
}
