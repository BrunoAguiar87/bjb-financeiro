// Servidor MCP mínimo (Streamable HTTP, sem sessão) com as ferramentas do painel.
import {
  CATEGORIAS, TIPOS_DESPESA, lerDados, montarResumo, listarPagar, listarReceber,
  listarFornecedores, criarContaPagar, marcarContaPaga, dataValida,
} from "./dados.mjs";

export const VERSOES_PROTOCOLO = ["2025-06-18", "2025-03-26", "2024-11-05"];
const INFO = { name: "bjb-financeiro", title: "Painel Financeiro BJB", version: "1.1.0" };
const INSTRUCOES =
  "Acesso ao Painel Financeiro da BJB Caldeiraria Industrial. Valores em reais (BRL), datas AAAA-MM-DD. " +
  "Antes de criar uma conta a pagar, confira com listar_contas_pagar se ela já não foi lançada. " +
  "Uma conta paga que ainda não está no painel pode ser lançada já como paga (criar_conta_pagar com status pago e dataPagamento). " +
  "Uma conta pendente que já está no painel é marcada como paga com marcar_conta_paga, pelo id. " +
  "Este conector não apaga lançamentos e só altera o status, a data de pagamento e a observação de uma conta a pagar ao marcá-la como paga.";

const filtrosLista = {
  status: { type: "string", description: "pendente, pago (a pagar), recebido (a receber) ou todos. Padrão: todos." },
  de: { type: "string", description: "Vencimento a partir de (AAAA-MM-DD)." },
  ate: { type: "string", description: "Vencimento até (AAAA-MM-DD)." },
  busca: { type: "string", description: "Texto para procurar (fornecedor/cliente, descrição, nº documento)." },
  limite: { type: "integer", description: "Máximo de itens (1 a 200). Padrão 50.", minimum: 1, maximum: 200 },
};

export const FERRAMENTAS = [
  {
    name: "resumo_caixa",
    title: "Resumo do caixa",
    description: "Saldo atual informado no painel, totais pendentes a pagar e a receber, contas vencidas e projeção de caixa dos próximos 30 dias.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "listar_contas_pagar",
    title: "Listar contas a pagar",
    description: "Lista contas a pagar do painel, ordenadas por vencimento, com filtros opcionais.",
    inputSchema: { type: "object", properties: filtrosLista, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "listar_contas_receber",
    title: "Listar contas a receber",
    description: "Lista contas a receber do painel, ordenadas por vencimento, com filtros opcionais.",
    inputSchema: { type: "object", properties: filtrosLista, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "listar_fornecedores",
    title: "Listar fornecedores",
    description: "Lista fornecedores cadastrados no painel (razão social, CNPJ, cidade, segmento). Útil para usar o mesmo nome ao lançar uma conta.",
    inputSchema: { type: "object", properties: { busca: { type: "string", description: "Parte do nome ou do CNPJ." } }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "criar_conta_pagar",
    title: "Lançar conta a pagar",
    description:
      "Cria uma nova conta a pagar no painel. Padrão: PENDENTE (por exemplo, um boleto recebido por e-mail). " +
      "Para um comprovante de algo já pago, envie status pago e dataPagamento; como no formulário do painel, " +
      "lançar já como paga NÃO mexe no saldo atual. " +
      "Recusa se já existir uma conta do mesmo fornecedor, mesmo vencimento e mesmo valor ou mesmo nº de documento, " +
      "a menos que permitir_duplicada seja true. Não altera nem apaga nada.",
    inputSchema: {
      type: "object",
      properties: {
        descricao: { type: "string", description: "O que é a conta (ex.: BOLETO NF 70245 PARCELA A)." },
        fornecedor: { type: "string", description: "Nome do fornecedor/beneficiário." },
        valor: { type: "number", description: "Valor em reais, ex.: 231.00", exclusiveMinimum: 0 },
        vencimento: { type: "string", description: "Data de vencimento AAAA-MM-DD." },
        numeroDocumento: { type: "string", description: "Nº da nota fiscal ou do documento, se houver." },
        categoria: { type: "string", enum: CATEGORIAS, description: "Categoria do painel. Padrão: Outros." },
        tipoDespesa: { type: "string", enum: TIPOS_DESPESA, description: "Padrão: Discricionária." },
        observacao: { type: "string", description: "Observação livre (ex.: de onde veio o boleto)." },
        status: { type: "string", enum: ["pendente", "pago"], description: "Padrão: pendente. Use pago para uma conta que já foi paga." },
        dataPagamento: { type: "string", description: "Data em que foi paga (AAAA-MM-DD). Obrigatória com status pago." },
        permitir_duplicada: { type: "boolean", description: "Só use true se o usuário confirmou que não é duplicata." },
      },
      required: ["descricao", "fornecedor", "valor", "vencimento"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "marcar_conta_paga",
    title: "Marcar conta a pagar como paga",
    description:
      "Marca como paga uma conta a pagar PENDENTE que já está no painel, pelo id (veja em listar_contas_pagar). " +
      "Muda só o status para pago e a data de pagamento; se observacao vier, ela é acrescentada à observação existente. " +
      "Como o botão Pendente → Pago do painel, desconta o valor da conta do saldo atual. Se o saldo atual já " +
      "considera esse pagamento (por exemplo, foi acertado pelo extrato do banco depois dele), envie ajustar_saldo false. " +
      "Recusa se a conta já estiver paga. Não apaga nada.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "id da conta a pagar (de listar_contas_pagar)." },
        dataPagamento: { type: "string", description: "Data em que foi paga (AAAA-MM-DD)." },
        observacao: { type: "string", description: "Opcional. Texto acrescentado à observação (ex.: PAGO VIA PIX ITAÚ)." },
        ajustar_saldo: { type: "boolean", description: "Padrão true: desconta o valor do saldo atual, como o painel. Use false se o saldo já considera o pagamento." },
      },
      required: ["id", "dataPagamento"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

function resultado(obj, erro = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(obj, null, 2) }],
    structuredContent: obj,
    isError: erro,
  };
}

function checarDatas(a) {
  for (const k of ["de", "ate"]) if (a[k] && !dataValida(a[k])) return k + " deve estar no formato AAAA-MM-DD";
  return null;
}

export async function chamarFerramenta(nome, args, deps) {
  const a = args && typeof args === "object" ? args : {};
  const db = deps.db();
  switch (nome) {
    case "resumo_caixa": {
      const d = await lerDados(db, ["payables", "receivables"]);
      return resultado(montarResumo(d));
    }
    case "listar_contas_pagar": {
      const e = checarDatas(a); if (e) return resultado({ erro: e }, true);
      const d = await lerDados(db, ["payables"]);
      return resultado(listarPagar(d.payables, a));
    }
    case "listar_contas_receber": {
      const e = checarDatas(a); if (e) return resultado({ erro: e }, true);
      const d = await lerDados(db, ["receivables"]);
      return resultado(listarReceber(d.receivables, a));
    }
    case "listar_fornecedores": {
      const d = await lerDados(db, ["fornecedores"]);
      return resultado({ fornecedores: listarFornecedores(d.fornecedores, a) });
    }
    case "criar_conta_pagar": {
      const r = await criarContaPagar(db, a, { serverTimestamp: deps.serverTimestamp, permitirDuplicada: a.permitir_duplicada === true });
      if (r.erros) return resultado({ erro: "Dados inválidos", detalhes: r.erros }, true);
      if (r.duplicada) return resultado({ erro: "Parece já estar lançada. Nada foi criado.", existente: r.existente }, true);
      const msg = r.criada.status === "pago" ? "Conta a pagar lançada como paga (saldo atual não foi alterado)." : "Conta a pagar lançada como pendente.";
      return resultado({ mensagem: msg, conta: r.criada });
    }
    case "marcar_conta_paga": {
      const r = await marcarContaPaga(db, { id: a.id, dataPagamento: a.dataPagamento, observacao: a.observacao, ajustarSaldo: a.ajustar_saldo }, { serverTimestamp: deps.serverTimestamp });
      if (r.erros) return resultado({ erro: "Dados inválidos", detalhes: r.erros }, true);
      if (r.naoEncontrada) return resultado({ erro: "Nenhuma conta a pagar com esse id. Nada foi alterado." }, true);
      if (r.jaPaga) return resultado({ erro: "Essa conta já está paga. Nada foi alterado.", existente: r.existente }, true);
      return resultado({
        mensagem: r.saldoAjustado ? "Conta marcada como paga e valor descontado do saldo atual." : "Conta marcada como paga; saldo atual não foi alterado.",
        conta: r.conta, saldoAntes: r.saldoAntes, saldoDepois: r.saldoDepois,
      });
    }
    default:
      return null;
  }
}

function erroRpc(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

async function tratarMensagem(msg, deps) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return erroRpc(msg && msg.id, -32600, "Requisição inválida");
  }
  const ehNotificacao = msg.id === undefined || msg.id === null;
  if (ehNotificacao) return null; // notifications/initialized etc.
  const { id, method, params = {} } = msg;
  try {
    switch (method) {
      case "initialize": {
        const pedida = params.protocolVersion;
        return {
          jsonrpc: "2.0", id,
          result: {
            protocolVersion: VERSOES_PROTOCOLO.includes(pedida) ? pedida : VERSOES_PROTOCOLO[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: INFO,
            instructions: INSTRUCOES,
          },
        };
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: FERRAMENTAS } };
      case "tools/call": {
        const r = await chamarFerramenta(params.name, params.arguments, deps);
        if (!r) return erroRpc(id, -32602, "Ferramenta desconhecida: " + params.name);
        return { jsonrpc: "2.0", id, result: r };
      }
      case "resources/list":
        return { jsonrpc: "2.0", id, result: { resources: [] } };
      case "prompts/list":
        return { jsonrpc: "2.0", id, result: { prompts: [] } };
      default:
        return erroRpc(id, -32601, "Método não suportado: " + method);
    }
  } catch (err) {
    console.error("Erro em", method, err);
    if (method === "tools/call") {
      return { jsonrpc: "2.0", id, result: resultado({ erro: String((err && err.message) || err) }, true) };
    }
    return erroRpc(id, -32603, "Erro interno");
  }
}

// Recebe o corpo JSON (objeto ou lista) e devolve {status, corpo}.
export async function tratarCorpo(corpo, deps) {
  if (Array.isArray(corpo)) {
    const resps = (await Promise.all(corpo.map((m) => tratarMensagem(m, deps)))).filter(Boolean);
    return resps.length ? { status: 200, corpo: resps } : { status: 202, corpo: null };
  }
  const r = await tratarMensagem(corpo, deps);
  return r ? { status: 200, corpo: r } : { status: 202, corpo: null };
}
