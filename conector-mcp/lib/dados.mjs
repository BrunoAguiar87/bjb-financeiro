// Leitura e gravação dos dados do Painel Financeiro BJB no Firestore.
//
// O painel (index.html) guarda tudo no formato "v2":
//   arquivos_orc/dadosv2_principal   -> manifesto {versao, partes:{chave:{n,h}}, saldoAtual, metaMensal, ...}
//   arquivos_orc/dadosv2_<chave>_<i> -> pedaço i do JSON da lista <chave> ({conteudo: "..."})
// Este módulo reproduz exatamente o mesmo formato (mesmo hash e mesmo tamanho de pedaço),
// para que o painel aberto no navegador leia as alterações sem perceber diferença.

export const COLECAO = "arquivos_orc";
export const DOC_MANIFESTO = "dadosv2_principal";
export const TAM_PARTE = 200000;
export const CATEGORIAS = [
  "Materiais e insumos", "Mão de obra", "Pró-labore", "Manutenção de equipamentos",
  "Compra de equipamento", "Impostos e taxas", "Aluguel e utilidades", "Refeição",
  "Combustível", "Outros",
];
export const TIPOS_DESPESA = ["Discricionária", "Mensal"];
export const AUTOR = "claude-conector";
export const STATUS_NOVA = ["pendente", "pago"];

// Mesmo hash do painel (função hashStr do index.html).
export function hashStr(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) { h = ((h << 5) + h + s.charCodeAt(i)) | 0; }
  return (h >>> 0).toString(16) + "-" + s.length;
}

export function dividirEmPartes(json) {
  const n = Math.max(1, Math.ceil(json.length / TAM_PARTE));
  const partes = [];
  for (let i = 0; i < n; i++) partes.push(json.substr(i * TAM_PARTE, TAM_PARTE));
  return partes;
}

function refParte(db, chave, i) {
  return db.collection(COLECAO).doc("dadosv2_" + chave + "_" + i);
}
function refManifesto(db) {
  return db.collection(COLECAO).doc(DOC_MANIFESTO);
}
function vazioDe(chave) { return chave === "usuarios" ? {} : []; }

// Lê uma lista (payables, receivables, ...) usando o leitor dado (db ou transação).
async function lerLista(db, leitor, man, chave) {
  const info = (man.partes || {})[chave];
  if (!info || !info.n) return { lista: vazioDe(chave), info: null };
  const refs = [];
  for (let i = 0; i < info.n; i++) refs.push(refParte(db, chave, i));
  const docs = await leitor.getAll(...refs);
  const pedacos = docs.map((d) => (d.exists ? (d.data().conteudo || "") : null));
  if (pedacos.includes(null)) throw new Error("Dados incompletos no servidor (" + chave + "). Tente de novo em alguns segundos.");
  const json = pedacos.join("");
  if (hashStr(json) !== info.h) throw new Error("Dados em gravação no servidor (" + chave + "). Tente de novo em alguns segundos.");
  return { lista: JSON.parse(json), info };
}

export async function lerDados(db, chaves) {
  const snap = await refManifesto(db).get();
  if (!snap.exists) throw new Error("Manifesto de dados não encontrado no Firestore.");
  const man = snap.data();
  const out = { saldoAtual: Number(man.saldoAtual) || 0, metaMensal: Number(man.metaMensal) || 0 };
  for (const k of chaves) out[k] = (await lerLista(db, db, man, k)).lista;
  return out;
}

// ── datas ────────────────────────────────────────────────
export function hojeSP(agora = new Date()) {
  // Data de hoje no fuso de São Paulo, no formato YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);
}
export function somarDias(iso, dias) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}
export function dataValida(iso) {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(iso + "T12:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === iso;
}

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const norm = (s) => String(s == null ? "" : s).normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
const soDigitos = (s) => String(s == null ? "" : s).replace(/\D/g, "").replace(/^0+(?=\d)/, "");

// ── resumo do caixa ─────────────────────────────────────
export function montarResumo(dados, hoje = hojeSP()) {
  const pag = (dados.payables || []).filter((p) => p.status === "pendente");
  const rec = (dados.receivables || []).filter((r) => r.status === "pendente");
  const soma = (l) => r2(l.reduce((s, x) => s + (Number(x.valor) || 0), 0));
  const fim30 = somarDias(hoje, 30);
  const pagVenc = pag.filter((p) => p.vencimento < hoje);
  const recVenc = rec.filter((r) => r.vencimento < hoje);
  const pag30 = pag.filter((p) => p.vencimento >= hoje && p.vencimento <= fim30);
  const rec30 = rec.filter((r) => r.vencimento >= hoje && r.vencimento <= fim30);

  // Projeção dia a dia igual à do painel (só lançamentos pendentes com vencimento de hoje a +30 dias)
  let saldo = r2(dados.saldoAtual);
  let menor = { data: hoje, saldo };
  for (let i = 0; i <= 30; i++) {
    const dia = somarDias(hoje, i);
    saldo = r2(saldo + soma(rec.filter((r) => r.vencimento === dia)) - soma(pag.filter((p) => p.vencimento === dia)));
    if (saldo < menor.saldo) menor = { data: dia, saldo };
  }
  return {
    hoje,
    saldoAtual: r2(dados.saldoAtual),
    metaMensal: r2(dados.metaMensal),
    contasAPagarPendentes: { quantidade: pag.length, total: soma(pag) },
    contasAReceberPendentes: { quantidade: rec.length, total: soma(rec) },
    pagarVencidas: { quantidade: pagVenc.length, total: soma(pagVenc) },
    receberVencidas: { quantidade: recVenc.length, total: soma(recVenc) },
    proximos30Dias: {
      ate: fim30,
      saidas: soma(pag30),
      entradas: soma(rec30),
      saldoProjetadoFinal: saldo,
      menorSaldoProjetado: menor,
    },
    observacao: "Saldo atual é o informado no painel. A projeção não inclui contas já vencidas.",
  };
}

// ── listagens ───────────────────────────────────────────
function filtrar(lista, { status, de, ate, busca }, campos) {
  const b = norm(busca || "");
  return lista.filter((x) => {
    if (status && status !== "todos" && x.status !== status) return false;
    if (de && !(x.vencimento >= de)) return false;
    if (ate && !(x.vencimento <= ate)) return false;
    if (b && !campos.some((c) => norm(x[c]).includes(b))) return false;
    return true;
  }).sort((a, b2) => String(a.vencimento).localeCompare(String(b2.vencimento)));
}
function limitar(lista, limite) {
  const n = Math.min(Math.max(parseInt(limite || 50, 10) || 50, 1), 200);
  return { total: lista.length, mostrando: Math.min(n, lista.length), itens: lista.slice(0, n) };
}

export function listarPagar(payables, filtros = {}) {
  const l = filtrar(payables || [], filtros, ["descricao", "fornecedor", "numeroDocumento", "observacao"]);
  const r = limitar(l, filtros.limite);
  r.somaValores = r2(l.reduce((s, x) => s + (Number(x.valor) || 0), 0));
  r.itens = r.itens.map((p) => ({
    id: p.id, descricao: p.descricao, fornecedor: p.fornecedor, numeroDocumento: p.numeroDocumento || "",
    valor: r2(p.valor), vencimento: p.vencimento, status: p.status, categoria: p.categoria || "",
    tipoDespesa: p.tipoDespesa || "", dataPagamento: p.dataPagamento || "", observacao: p.observacao || "",
  }));
  return r;
}

export function listarReceber(receivables, filtros = {}) {
  const l = filtrar(receivables || [], filtros, ["cliente", "orcamento", "nf", "numeroDocumento", "observacao"]);
  const r = limitar(l, filtros.limite);
  r.somaValores = r2(l.reduce((s, x) => s + (Number(x.valor) || 0), 0));
  r.itens = r.itens.map((x) => ({
    id: x.id, cliente: x.cliente, orcamento: x.orcamento || "", nf: x.nf || "", numeroDocumento: x.numeroDocumento || "",
    valor: r2(x.valor), vencimento: x.vencimento, status: x.status, dataRecebimento: x.dataRecebimento || "",
    observacao: x.observacao || "",
  }));
  return r;
}

export function listarFornecedores(fornecedores, { busca } = {}) {
  const b = norm(busca || "");
  return (fornecedores || [])
    .filter((f) => !b || norm(f.razaoSocial).includes(b) || soDigitos(f.cnpj).includes(soDigitos(busca)) && soDigitos(busca) !== "")
    .map((f) => ({ id: f.id, razaoSocial: f.razaoSocial, cnpj: f.cnpj || "", cidade: f.cidade || "", estado: f.estado || "", segmento: f.segmento || "", status: f.status || "" }));
}

// ── nova conta a pagar ──────────────────────────────────
export function validarNovaConta(entrada) {
  const e = entrada || {};
  const erros = [];
  const descricao = String(e.descricao || "").trim().toUpperCase();
  const fornecedor = String(e.fornecedor || "").trim().toUpperCase();
  const numeroDocumento = String(e.numeroDocumento || "").trim().toUpperCase();
  const valor = typeof e.valor === "string" ? Number(e.valor.replace(/\./g, "").replace(",", ".")) : Number(e.valor);
  const vencimento = String(e.vencimento || "").trim();
  const categoria = e.categoria ? String(e.categoria) : "Outros";
  const tipoDespesa = e.tipoDespesa ? String(e.tipoDespesa) : "Discricionária";
  const observacao = String(e.observacao || "").trim().toUpperCase();
  const status = e.status ? String(e.status).trim().toLowerCase() : "pendente";
  const dataPagamento = String(e.dataPagamento || "").trim();
  if (!descricao) erros.push("descricao é obrigatória");
  if (!fornecedor) erros.push("fornecedor é obrigatório");
  if (!(valor > 0) || !isFinite(valor) || valor > 10000000) erros.push("valor deve ser um número maior que zero");
  if (!dataValida(vencimento)) erros.push("vencimento deve ser uma data no formato AAAA-MM-DD");
  if (!CATEGORIAS.includes(categoria)) erros.push("categoria deve ser uma de: " + CATEGORIAS.join(", "));
  if (!TIPOS_DESPESA.includes(tipoDespesa)) erros.push("tipoDespesa deve ser uma de: " + TIPOS_DESPESA.join(", "));
  if (descricao.length > 200 || fornecedor.length > 200 || numeroDocumento.length > 100 || observacao.length > 1000) erros.push("algum texto está longo demais");
  if (!STATUS_NOVA.includes(status)) erros.push("status deve ser pendente ou pago");
  if (status === "pago" && !dataValida(dataPagamento)) erros.push("dataPagamento (AAAA-MM-DD) é obrigatória quando status é pago");
  if (status === "pendente" && dataPagamento) erros.push("dataPagamento só vale com status pago");
  if (erros.length) return { erros };
  return { conta: { descricao, fornecedor, numeroDocumento, valor: r2(valor), vencimento, categoria, tipoDespesa, observacao, status, dataPagamento: status === "pago" ? dataPagamento : "" } };
}

// Procura uma conta a pagar que pareça ser a mesma: mesmo fornecedor e mesmo vencimento,
// com o mesmo nº de documento ou o mesmo valor.
export function acharDuplicada(payables, conta) {
  const f = norm(conta.fornecedor);
  const doc = soDigitos(conta.numeroDocumento) || norm(conta.numeroDocumento);
  return (payables || []).find((p) => {
    const mesmoForn = norm(p.fornecedor) === f;
    if (!mesmoForn) return false;
    const docP = soDigitos(p.numeroDocumento) || norm(p.numeroDocumento);
    if (p.vencimento !== conta.vencimento) return false; // parcelas do mesmo documento vencem em datas diferentes
    if (doc && docP && doc === docP) return true;
    return r2(p.valor) === conta.valor;
  }) || null;
}

export function novoId() {
  return Math.random().toString(36).slice(2, 10);
}

// Grava uma nova conta a pagar dentro de uma transação, para não perder alterações
// feitas ao mesmo tempo pelo painel aberto no navegador.
export async function criarContaPagar(db, entrada, { serverTimestamp, permitirDuplicada = false } = {}) {
  const v = validarNovaConta(entrada);
  if (v.erros) return { ok: false, erros: v.erros };
  const conta = v.conta;
  return db.runTransaction(async (t) => {
    const manRef = refManifesto(db);
    const manSnap = await t.get(manRef);
    if (!manSnap.exists) throw new Error("Manifesto de dados não encontrado no Firestore.");
    const man = manSnap.data();
    const { lista: payables, info } = await lerLista(db, t, man, "payables");
    const dup = acharDuplicada(payables, conta);
    if (dup && !permitirDuplicada) {
      return { ok: false, duplicada: true, existente: listarPagar([dup]).itens[0] };
    }
    const nova = {
      id: novoId(), descricao: conta.descricao, fornecedor: conta.fornecedor, numeroDocumento: conta.numeroDocumento,
      valor: conta.valor, vencimento: conta.vencimento, categoria: conta.categoria, tipoDespesa: conta.tipoDespesa,
      status: conta.status, projetoId: "", observacao: conta.observacao, recorrente: false, dataPagamento: conta.dataPagamento,
      origem: AUTOR,
    };
    gravarPayables(db, t, manRef, payables.concat([nova]), info, { serverTimestamp });
    return { ok: true, criada: listarPagar([nova]).itens[0] };
  });
}

// Regrava a lista de contas a pagar (e, se pedido, o saldo) dentro da transação,
// no mesmo formato do painel. Só toca no manifesto nos campos indicados.
function gravarPayables(db, t, manRef, novaLista, info, { serverTimestamp, saldoAtual } = {}) {
  const json = JSON.stringify(novaLista);
  const partes = dividirEmPartes(json);
  partes.forEach((conteudo, i) => t.set(refParte(db, "payables", i), { conteudo }));
  const nAntigo = info ? info.n : 0;
  for (let j = partes.length; j < nAntigo; j++) t.delete(refParte(db, "payables", j));
  const atualizacao = {
    "partes.payables": { n: partes.length, h: hashStr(json) },
    atualizadoPor: AUTOR,
  };
  if (saldoAtual !== undefined) atualizacao.saldoAtual = saldoAtual;
  if (serverTimestamp) atualizacao.atualizadoEm = serverTimestamp();
  t.update(manRef, atualizacao);
}

// ── marcar conta existente como paga ─────────────────────
export function validarMarcarPaga(entrada) {
  const e = entrada || {};
  const erros = [];
  const id = String(e.id || "").trim();
  const dataPagamento = String(e.dataPagamento || "").trim();
  const observacao = String(e.observacao || "").trim().toUpperCase();
  if (!id) erros.push("id é obrigatório (veja em listar_contas_pagar)");
  if (!dataValida(dataPagamento)) erros.push("dataPagamento deve ser uma data no formato AAAA-MM-DD");
  if (observacao.length > 1000) erros.push("observacao está longa demais");
  if (e.ajustarSaldo !== undefined && typeof e.ajustarSaldo !== "boolean") erros.push("ajustarSaldo deve ser true ou false");
  if (erros.length) return { erros };
  return { pedido: { id, dataPagamento, observacao, ajustarSaldo: e.ajustarSaldo !== false } };
}

// Muda uma conta a pagar PENDENTE para paga: só status, dataPagamento e (se enviada)
// acrescenta a observação. Como o botão "Pendente → Pago" do painel, desconta o valor
// do saldo atual, a menos que ajustarSaldo seja false.
export async function marcarContaPaga(db, entrada, { serverTimestamp } = {}) {
  const v = validarMarcarPaga(entrada);
  if (v.erros) return { ok: false, erros: v.erros };
  const { id, dataPagamento, observacao, ajustarSaldo } = v.pedido;
  return db.runTransaction(async (t) => {
    const manRef = refManifesto(db);
    const manSnap = await t.get(manRef);
    if (!manSnap.exists) throw new Error("Manifesto de dados não encontrado no Firestore.");
    const man = manSnap.data();
    const { lista: payables, info } = await lerLista(db, t, man, "payables");
    const idx = payables.findIndex((p) => p.id === id);
    if (idx < 0) return { ok: false, naoEncontrada: true };
    const atual = payables[idx];
    if (atual.status === "pago") return { ok: false, jaPaga: true, existente: listarPagar([atual]).itens[0] };
    const obsNova = observacao
      ? (atual.observacao ? String(atual.observacao) + " | " + observacao : observacao)
      : atual.observacao;
    const paga = Object.assign({}, atual, { status: "pago", dataPagamento });
    if (observacao) paga.observacao = obsNova;
    const novaLista = payables.slice();
    novaLista[idx] = paga;
    const saldoAntes = r2(man.saldoAtual);
    const saldoDepois = ajustarSaldo ? r2(saldoAntes - (Number(atual.valor) || 0)) : saldoAntes;
    gravarPayables(db, t, manRef, novaLista, info, { serverTimestamp, saldoAtual: ajustarSaldo ? saldoDepois : undefined });
    return { ok: true, conta: listarPagar([paga]).itens[0], saldoAntes, saldoDepois, saldoAjustado: ajustarSaldo };
  });
}
