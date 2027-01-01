import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { criarFakeDb } from "./fake-firestore.mjs";
import { hashStr, dividirEmPartes, TAM_PARTE, lerDados, criarContaPagar, marcarContaPaga, montarResumo, acharDuplicada, validarNovaConta } from "../lib/dados.mjs";
import { tratarCorpo } from "../lib/mcp.mjs";

// Monta um banco no mesmo formato que o painel grava (saveState do index.html).
function bancoDoPainel(dados) {
  const inicial = {};
  const partes = {};
  for (const k of ["payables", "receivables", "clientes", "fornecedores", "orcamentos", "projetos", "lixeira", "usuarios"]) {
    const json = JSON.stringify(dados[k] || (k === "usuarios" ? {} : []));
    const ps = dividirEmPartes(json);
    partes[k] = { n: ps.length, h: hashStr(json) };
    ps.forEach((c, i) => { inicial["arquivos_orc/dadosv2_" + k + "_" + i] = { conteudo: c }; });
  }
  inicial["arquivos_orc/dadosv2_principal"] = {
    versao: 2, partes, saldoAtual: dados.saldoAtual || 0, metaMensal: 0,
    brevoApiKey: "segredo-nao-deve-sair", atualizadoPor: "dono@exemplo.com",
  };
  return criarFakeDb(inicial);
}

const base = () => ({
  saldoAtual: 1000,
  payables: [
    { id: "a1", descricao: "INTERNET", fornecedor: "NEOLINK", numeroDocumento: "", valor: 149.9, vencimento: "2026-12-07", categoria: "Aluguel e utilidades", tipoDespesa: "Mensal", status: "pendente", dataPagamento: "" },
    { id: "a2", descricao: "NF 70245 A", fornecedor: "COFAC", numeroDocumento: "70245", valor: 231, vencimento: "2026-12-24", categoria: "Materiais e insumos", tipoDespesa: "Discricionária", status: "pendente", dataPagamento: "" },
  ],
  receivables: [
    { id: "r1", cliente: "SUSPENSYS", valor: 5000, vencimento: "2026-12-20", status: "pendente" },
  ],
  fornecedores: [{ id: "f1", razaoSocial: "COFAC LTDA", cnpj: "12.345.678/0001-90", status: "ativo" }],
});

test("hash igual ao do painel (index.html)", () => {
  const html = readFileSync(fileURLToPath(new URL("../../index.html", import.meta.url)), "utf8");
  const m = html.match(/function hashStr\(s\)\{[\s\S]*?\n  \}/);
  assert.ok(m, "hashStr não encontrado no index.html");
  const hashPainel = new Function(m[0] + "; return hashStr;")();
  for (const s of ["", "abc", JSON.stringify(base()), "ação ÇÃO 😀".repeat(1000)]) {
    assert.equal(hashStr(s), hashPainel(s));
  }
  assert.ok(html.includes("var TAM_PARTE=" + TAM_PARTE + ";"), "tamanho de parte mudou no painel");
});

test("cria conta a pagar no formato do painel e mantém o resto intacto", async () => {
  const db = bancoDoPainel(base());
  const antesReceber = JSON.stringify(db.docs.get("arquivos_orc/dadosv2_receivables_0"));
  const r = await criarContaPagar(db, { descricao: "Boleto NF 436337", fornecedor: "Luitex", valor: 289, vencimento: "2026-12-23", numeroDocumento: "436337", categoria: "Materiais e insumos" }, { serverTimestamp: () => "TS" });
  assert.equal(r.ok, true);
  assert.equal(r.criada.fornecedor, "LUITEX");
  assert.equal(r.criada.status, "pendente");
  const d = await lerDados(db, ["payables", "receivables"]);
  assert.equal(d.payables.length, 3);
  assert.equal(d.payables[2].descricao, "BOLETO NF 436337");
  assert.equal(d.payables[2].origem, "claude-conector");
  assert.deepEqual(Object.keys(d.payables[0]), Object.keys(base().payables[0]));
  const man = db.docs.get("arquivos_orc/dadosv2_principal");
  assert.equal(man.atualizadoPor, "claude-conector");
  assert.equal(man.atualizadoEm, "TS");
  assert.equal(man.brevoApiKey, "segredo-nao-deve-sair"); // não apaga campos do manifesto
  assert.equal(JSON.stringify(db.docs.get("arquivos_orc/dadosv2_receivables_0")), antesReceber);
});

test("recusa duplicata e aceita parcela do mesmo documento em outra data", async () => {
  const db = bancoDoPainel(base());
  const dup = await criarContaPagar(db, { descricao: "x", fornecedor: "cofac", valor: 231, vencimento: "2026-12-24", numeroDocumento: "70245" });
  assert.equal(dup.duplicada, true);
  assert.equal(dup.existente.id, "a2");
  const parcelaB = await criarContaPagar(db, { descricao: "NF 70245 B", fornecedor: "COFAC", valor: 231, vencimento: "2027-01-24", numeroDocumento: "70245" });
  assert.equal(parcelaB.ok, true);
  const forcada = await criarContaPagar(db, { descricao: "x", fornecedor: "cofac", valor: 231, vencimento: "2026-12-24" }, { permitirDuplicada: true });
  assert.equal(forcada.ok, true);
});

test("valida entrada", () => {
  assert.ok(validarNovaConta({ descricao: "a", fornecedor: "b", valor: -1, vencimento: "2026-13-01" }).erros.length >= 2);
  assert.equal(validarNovaConta({ descricao: "a", fornecedor: "b", valor: "1.234,56", vencimento: "2026-12-01" }).conta.valor, 1234.56);
  assert.ok(validarNovaConta({ descricao: "a", fornecedor: "b", valor: 1, vencimento: "2026-12-01", categoria: "Inventada" }).erros);
});

test("lista grande continua dividida em partes depois de lançar", async () => {
  const muitos = base();
  for (let i = 0; i < 2500; i++) muitos.payables.push({ id: "x" + i, descricao: "ITEM DE TESTE COM DESCRIÇÃO LONGA " + i + " ".repeat(40), fornecedor: "F" + i, valor: 1, vencimento: "2026-01-01", status: "pago" });
  const db = bancoDoPainel(muitos);
  const nAntes = db.docs.get("arquivos_orc/dadosv2_principal").partes.payables.n;
  assert.ok(nAntes >= 2);
  const r = await criarContaPagar(db, { descricao: "novo", fornecedor: "novo", valor: 10, vencimento: "2026-12-30" });
  assert.equal(r.ok, true);
  const d = await lerDados(db, ["payables"]);
  assert.equal(d.payables.length, muitos.payables.length + 1);
});

test("resumo do caixa", async () => {
  const db = bancoDoPainel(base());
  const d = await lerDados(db, ["payables", "receivables"]);
  const r = montarResumo(d, "2026-12-10");
  assert.equal(r.pagarVencidas.total, 149.9);
  assert.equal(r.proximos30Dias.saidas, 231);
  assert.equal(r.proximos30Dias.entradas, 5000);
  assert.equal(r.proximos30Dias.saldoProjetadoFinal, 5769);
});

test("protocolo MCP: initialize, tools/list, tools/call e notificação", async () => {
  const db = bancoDoPainel(base());
  const deps = { db: () => db, serverTimestamp: () => "TS" };
  const ini = await tratarCorpo({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, deps);
  assert.equal(ini.corpo.result.protocolVersion, "2025-06-18");
  const notif = await tratarCorpo({ jsonrpc: "2.0", method: "notifications/initialized" }, deps);
  assert.equal(notif.status, 202);
  const lista = await tratarCorpo({ jsonrpc: "2.0", id: 2, method: "tools/list" }, deps);
  const nomes = lista.corpo.result.tools.map((t) => t.name);
  assert.deepEqual(nomes, ["resumo_caixa", "listar_contas_pagar", "listar_contas_receber", "listar_fornecedores", "criar_conta_pagar", "marcar_conta_paga"]);
  assert.ok(!nomes.some((n) => /apagar|excluir|delete|editar/.test(n)));
  const res = await tratarCorpo({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "listar_contas_pagar", arguments: { busca: "cofac" } } }, deps);
  assert.equal(res.corpo.result.structuredContent.total, 1);
  assert.ok(!JSON.stringify(res.corpo).includes("segredo-nao-deve-sair"));
  const forn = await tratarCorpo({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "listar_fornecedores", arguments: { busca: "12345678" } } }, deps);
  assert.equal(forn.corpo.result.structuredContent.fornecedores.length, 1);
  const ruim = await tratarCorpo({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "criar_conta_pagar", arguments: { descricao: "x" } } }, deps);
  assert.equal(ruim.corpo.result.isError, true);
  const desconhecido = await tratarCorpo({ jsonrpc: "2.0", id: 6, method: "nada" }, deps);
  assert.equal(desconhecido.corpo.error.code, -32601);
});

test("lança conta já paga sem mexer no saldo", async () => {
  const db = bancoDoPainel(base());
  const r = await criarContaPagar(db, { descricao: "LinkedIn jan", fornecedor: "LinkedIn", valor: 104.9, vencimento: "2027-01-01", status: "pago", dataPagamento: "2026-12-29" });
  assert.equal(r.ok, true);
  assert.equal(r.criada.status, "pago");
  assert.equal(r.criada.dataPagamento, "2026-12-29");
  const d = await lerDados(db, ["payables"]);
  assert.equal(d.saldoAtual, 1000);
  assert.ok(validarNovaConta({ descricao: "a", fornecedor: "b", valor: 1, vencimento: "2026-12-01", status: "pago" }).erros);
  assert.ok(validarNovaConta({ descricao: "a", fornecedor: "b", valor: 1, vencimento: "2026-12-01", status: "cancelado" }).erros);
  assert.ok(validarNovaConta({ descricao: "a", fornecedor: "b", valor: 1, vencimento: "2026-12-01", dataPagamento: "2026-12-01" }).erros);
  assert.equal(validarNovaConta({ descricao: "a", fornecedor: "b", valor: 1, vencimento: "2026-12-01" }).conta.status, "pendente");
});

test("marca conta pendente como paga e desconta do saldo, como o painel", async () => {
  const db = bancoDoPainel(base());
  const antesReceber = JSON.stringify(db.docs.get("arquivos_orc/dadosv2_receivables_0"));
  const r = await marcarContaPaga(db, { id: "a2", dataPagamento: "2026-12-24", observacao: "pix itaú" }, { serverTimestamp: () => "TS" });
  assert.equal(r.ok, true);
  assert.equal(r.saldoAntes, 1000);
  assert.equal(r.saldoDepois, 769);
  const d = await lerDados(db, ["payables"]);
  assert.equal(d.saldoAtual, 769);
  const a2 = d.payables.find((p) => p.id === "a2");
  const esperado = Object.assign({}, base().payables[1], { status: "pago", dataPagamento: "2026-12-24", observacao: "PIX ITAÚ" });
  assert.deepEqual(a2, esperado); // nenhum outro campo mudou
  assert.deepEqual(d.payables[0], base().payables[0]); // outra conta intacta
  const man = db.docs.get("arquivos_orc/dadosv2_principal");
  assert.equal(man.brevoApiKey, "segredo-nao-deve-sair");
  assert.equal(man.atualizadoPor, "claude-conector");
  assert.equal(JSON.stringify(db.docs.get("arquivos_orc/dadosv2_receivables_0")), antesReceber);
  const denovo = await marcarContaPaga(db, { id: "a2", dataPagamento: "2026-12-24" });
  assert.equal(denovo.jaPaga, true);
  assert.equal((await lerDados(db, [])).saldoAtual, 769);
});

test("marcar como paga: sem ajustar saldo, id inexistente, data inválida, observação acrescentada", async () => {
  const dados = base();
  dados.payables[0].observacao = "DEBITO AUTOMATICO";
  const db = bancoDoPainel(dados);
  const r = await marcarContaPaga(db, { id: "a1", dataPagamento: "2026-12-07", observacao: "conferido no extrato", ajustarSaldo: false });
  assert.equal(r.ok, true);
  assert.equal(r.saldoDepois, 1000);
  const d = await lerDados(db, ["payables"]);
  assert.equal(d.saldoAtual, 1000);
  assert.equal(d.payables[0].observacao, "DEBITO AUTOMATICO | CONFERIDO NO EXTRATO");
  assert.equal((await marcarContaPaga(db, { id: "zzz", dataPagamento: "2026-12-07" })).naoEncontrada, true);
  assert.ok((await marcarContaPaga(db, { id: "a2", dataPagamento: "07/12/2026" })).erros);
  assert.ok((await marcarContaPaga(db, { dataPagamento: "2026-12-07" })).erros);
});

test("protocolo MCP: marcar_conta_paga", async () => {
  const db = bancoDoPainel(base());
  const deps = { db: () => db, serverTimestamp: () => "TS" };
  const ok = await tratarCorpo({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "marcar_conta_paga", arguments: { id: "a1", dataPagamento: "2026-12-07" } } }, deps);
  assert.equal(ok.corpo.result.isError, false);
  assert.equal(ok.corpo.result.structuredContent.conta.status, "pago");
  assert.equal(ok.corpo.result.structuredContent.saldoDepois, 850.1);
  const ja = await tratarCorpo({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "marcar_conta_paga", arguments: { id: "a1", dataPagamento: "2026-12-07" } } }, deps);
  assert.equal(ja.corpo.result.isError, true);
  const sem = await tratarCorpo({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "marcar_conta_paga", arguments: { id: "a2", dataPagamento: "2026-12-24", ajustar_saldo: false } } }, deps);
  assert.equal(sem.corpo.result.structuredContent.saldoDepois, 850.1);
  const pago = await tratarCorpo({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "criar_conta_pagar", arguments: { descricao: "x", fornecedor: "y", valor: 10, vencimento: "2026-12-01", status: "pago", dataPagamento: "2026-12-01" } } }, deps);
  assert.equal(pago.corpo.result.structuredContent.conta.status, "pago");
});
