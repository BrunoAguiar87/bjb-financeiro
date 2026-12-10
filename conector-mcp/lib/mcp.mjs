// Servidor MCP mínimo (Streamable HTTP, sem sessão) com as ferramentas do painel.
import {
  CATEGORIAS, TIPOS_DESPESA, lerDados, montarResumo, listarPagar, listarReceber,
  listarFornecedores, criarContaPagar, dataValida,
} from "./dados.mjs";

export const VERSOES_PROTOCOLO = ["2025-06-18", "2025-03-26", "2024-11-05"];
const INFO = { name: "bjb-financeiro", title: "Painel Financeiro BJB", version: "1.0.0" };
const INSTRUCOES =
  "Acesso ao Painel Financeiro da BJB Caldeiraria Industrial. Valores em reais (BRL), datas AAAA-MM-DD. " +
  "Antes de criar uma conta a pagar, confira com listar_contas_pagar se ela já não foi lançada. " +
  "Este conector não apaga nem altera lançamentos existentes.";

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
      "Cria uma nova conta a pagar PENDENTE no painel (por exemplo, um boleto recebido por e-mail). " +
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
        permitir_duplicada: { type: "boolean", description: "Só use true se o usuário confirmou que não é duplicata." },
      },
      required: ["descricao", "fornecedor", "valor", "vencimento"],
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
      return resultado({ mensagem: "Conta a pagar lançada como pendente.", conta: r.criada });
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
