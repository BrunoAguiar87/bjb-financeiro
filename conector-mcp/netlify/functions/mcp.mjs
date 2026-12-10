// Netlify Function: endereço do conector MCP do Painel Financeiro BJB.
//   https://<site>.netlify.app/mcp/<MCP_TOKEN>
// Variáveis de ambiente (configuradas no Netlify, nunca no código):
//   MCP_TOKEN                 sequência secreta longa; só quem tem o endereço com ela usa o conector
//   FIREBASE_SERVICE_ACCOUNT  conteúdo do arquivo JSON da conta de serviço do Firebase
import { timingSafeEqual, createHash } from "node:crypto";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { tratarCorpo } from "../../lib/mcp.mjs";

let _db = null;
function db() {
  if (_db) return _db;
  const bruto = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!bruto) throw new Error("FIREBASE_SERVICE_ACCOUNT não configurada no Netlify.");
  let conta;
  try { conta = JSON.parse(bruto); } catch { throw new Error("FIREBASE_SERVICE_ACCOUNT não é um JSON válido."); }
  if (conta.private_key) conta.private_key = conta.private_key.replace(/\\n/g, "\n");
  const app = getApps()[0] || initializeApp({ credential: cert(conta), projectId: conta.project_id });
  _db = getFirestore(app);
  return _db;
}

function igual(a, b) {
  // Compara em tempo constante (usa hash para igualar tamanhos)
  const ha = createHash("sha256").update(String(a)).digest();
  const hb = createHash("sha256").update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

function json(status, corpo) {
  return new Response(corpo == null ? null : JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export default async (req, context) => {
  const esperado = process.env.MCP_TOKEN || "";
  if (esperado.length < 32) return json(503, { erro: "Conector não configurado (MCP_TOKEN ausente ou curto demais)." });

  const doCaminho = (context && context.params && context.params.token) || "";
  const auth = req.headers.get("authorization") || "";
  const doCabecalho = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!igual(doCaminho, esperado) && !igual(doCabecalho, esperado)) {
    return json(404, { erro: "Não encontrado" });
  }

  if (req.method === "GET" || req.method === "DELETE") {
    return new Response(null, { status: 405, headers: { allow: "POST" } });
  }
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });

  let corpo;
  try { corpo = await req.json(); } catch {
    return json(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } });
  }
  const r = await tratarCorpo(corpo, { db, serverTimestamp: () => FieldValue.serverTimestamp() });
  return json(r.status, r.corpo);
};

export const config = { path: ["/mcp", "/mcp/:token"] };
