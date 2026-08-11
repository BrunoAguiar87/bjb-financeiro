#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
processar_extrato.py — BJB Caldeiraria Industrial
Lê extratos do Itaú (CSV ou Excel), classifica as transações
e gera uma página HTML de revisão que insere os dados no BJB Financeiro.

Uso:
  python processar_extrato.py
  python processar_extrato.py --pasta "C:\\Users\\Caldeiraria\\Desktop\\Extratos BJB"
"""

import os
import sys
import glob
import json
import re
import argparse
import webbrowser
from datetime import datetime
from pathlib import Path

# ─── Configuração ─────────────────────────────────────────────────────────────

PASTA_EXTRATOS   = r"C:\Users\Caldeiraria\Desktop\Extratos BJB"
PASTA_PROCESSADO = r"C:\Users\Caldeiraria\Desktop\Extratos BJB\Processados"
PASTA_SAIDA      = r"C:\Users\Caldeiraria\Claude\Projects\Financeiro BJB"

FIREBASE_CONFIG = {
    "apiKey":            "AIzaSyCOJvOteG9JM_xyqF6H3OshVRzZYw73wd0",
    "authDomain":        "bjb-financeiro.firebaseapp.com",
    "projectId":         "bjb-financeiro",
    "storageBucket":     "bjb-financeiro.firebasestorage.app",
    "messagingSenderId": "623063549",
    "appId":             "1:623063549:web:3aff2e30703529bee1a994"
}

CATEGORIAS_PAGAR = [
    "Materiais e insumos",
    "Mão de obra",
    "Manutenção de equipamentos",
    "Compra de equipamento",
    "Impostos e taxas",
    "Aluguel e utilidades",
    "Refeição",
    "Combustível",
    "Outros"
]

CATEGORIAS_RECEBER = ["Receita de serviços", "Outros recebimentos"]

# ─── Regras de classificação automática ───────────────────────────────────────

REGRAS = [
    # Impostos e taxas
    (r"DARF|GPS|FGTS|INSS|ISS|SIMPLES|RECEITA FEDERAL|SEFAZ|TRIBUTO|IMPOSTO|DAS |IRPJ|CSLL|PIS |COFINS", "Impostos e taxas"),
    # Aluguel e utilidades
    (r"ALUGUEL|CPFL|ELEKTRO|ENEL|SABESP|COPASA|SANEAMENTO|INTERNET|VIVO|CLARO|TIM |OI |NET |TELEFON|ÁGUA |LUZ |ENERGIA|CONDOMIN", "Aluguel e utilidades"),
    # Combustível
    (r"POSTO|COMBUSTIV|GASOLING|DIESEL|PETROBRAS|IPIRANGA|SHELL|PETROBRÁS|ALCOOL|ETANOL", "Combustível"),
    # Refeição
    (r"RESTAURANTE|LANCHONETE|PADARIA|IFOOD|RAPPI|UBER EATS|REFEIÇÃO|ALIMENTAÇÃO|MERCADO|SUPERMERCADO|ATACADO|ATACADÃO", "Refeição"),
    # Manutenção de equipamentos
    (r"MANUTENCAO|MANUTENÇÃO|ASSISTÊNCIA|CONSERTO|REPARO|OFICINA|BORRACHARIA", "Manutenção de equipamentos"),
    # Materiais e insumos
    (r"MATERIAL|INSUMO|FERRAGEM|FERRAMENTAS|AÇO|ACO |TUBO|CHAPA|PARAFUSO|SOLDA|ELETRODO|EPI |EQUIPAMENTO DE PROT", "Materiais e insumos"),
    # Mão de obra
    (r"FOLHA|SALÁRIO|SALARIO|HOLERITE|ADIANTAMENTO|13 SAL|FÉRIAS|FERIAS|RPA |AUTÔNOMO|AUTONOMO|MEI |FUNCIONÁRIO", "Mão de obra"),
    # Compra de equipamento
    (r"MAQUINA|MÁQUINA|EQUIPAMENTO|TORNO|SOLDA(DOR|REIRA)|COMPRESSOR|GUINCHO|GUINDASTE", "Compra de equipamento"),
]

def classificar(descricao: str) -> str:
    desc_up = descricao.upper()
    for padrao, categoria in REGRAS:
        if re.search(padrao, desc_up):
            return categoria
    return "Outros"

# ─── Parser do CSV Itaú ────────────────────────────────────────────────────────

def limpar_valor(s: str) -> float:
    """Converte '1.234,56' ou '-1234,56' para float."""
    s = str(s).strip().replace(" ", "")
    s = s.replace(".", "").replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return 0.0

def parse_data(s: str) -> str:
    """Converte DD/MM/AAAA para AAAA-MM-DD."""
    s = str(s).strip()
    for fmt in ("%d/%m/%Y", "%d/%m/%y"):
        try:
            return datetime.strptime(s, fmt).strftime("%Y-%m-%d")
        except ValueError:
            pass
    return ""

def detectar_formato(linhas: list) -> str:
    """Retorna 'novo' ou 'antigo' baseado nos cabeçalhos."""
    for linha in linhas[:20]:
        l = ";".join(linha).upper()
        if "TIPO" in l and "IDENTIFICADOR" in l:
            return "novo"
        if "HISTORICO" in l or "HISTÓRICO" in l or "DOCTO" in l:
            return "antigo"
    return "novo"

def parse_csv_itau(caminho: str) -> list:
    """Lê CSV do Itaú e retorna lista de transações."""
    import csv

    # Tenta ler o arquivo com diferentes encodings
    conteudo = None
    for enc in ["latin-1", "utf-8", "utf-8-sig", "cp1252"]:
        try:
            with open(caminho, encoding=enc, errors="replace") as f:
                conteudo = f.read()
            break
        except Exception:
            continue

    if conteudo is None:
        print(f"  ERRO: Não consegui ler {caminho}")
        return []

    linhas = [l.split(";") for l in conteudo.splitlines() if l.strip()]
    fmt = detectar_formato(linhas)

    transacoes = []
    header_encontrado = False
    col = {}

    for linha in linhas:
        celulas = [c.strip().strip('"') for c in linha]
        linha_str = ";".join(celulas).upper()

        # Detecta linha de cabeçalho
        if not header_encontrado:
            if fmt == "novo" and "DATA" in linha_str and "TIPO" in linha_str:
                for i, c in enumerate(celulas):
                    cu = c.upper()
                    if "DATA" in cu:       col["data"]   = i
                    if "TIPO" in cu:       col["tipo"]   = i
                    if "VALOR" in cu:      col["valor"]  = i
                    if "DESCRI" in cu or "HISTOR" in cu: col["desc"] = i
                    if "IDENTIF" in cu or "DOCTO" in cu: col["id"]   = i
                header_encontrado = True
                continue
            elif fmt == "antigo" and ("DATA" in linha_str) and ("HIST" in linha_str or "DOCTO" in linha_str):
                for i, c in enumerate(celulas):
                    cu = c.upper()
                    if "DATA" in cu:          col["data"]    = i
                    if "HIST" in cu:          col["desc"]    = i
                    if "DOCTO" in cu:         col["id"]      = i
                    if "CRÉD" in cu or "CRED" in cu: col["credito"] = i
                    if "DÉB"  in cu or "DEB"  in cu: col["debito"]  = i
                header_encontrado = True
                continue
            continue

        if len(celulas) < 3:
            continue

        # Pula linhas de rodapé/saldo
        c0 = celulas[0].strip()
        if not re.match(r"\d{2}/\d{2}/\d{2,4}", c0):
            continue

        try:
            data_iso = parse_data(c0)
            if not data_iso:
                continue

            if fmt == "novo":
                tipo_raw = celulas[col.get("tipo", 1)].strip().lower()
                valor_raw = limpar_valor(celulas[col.get("valor", 2)])
                desc = celulas[col.get("desc", 4)].strip() if "desc" in col else celulas[-1].strip()
                doc  = celulas[col.get("id", 3)].strip() if "id" in col else ""

                if valor_raw < 0 or "déb" in tipo_raw or "deb" in tipo_raw:
                    tipo = "pagar"
                    valor = abs(valor_raw)
                else:
                    tipo = "receber"
                    valor = abs(valor_raw)

            else:  # antigo
                desc  = celulas[col.get("desc", 1)].strip()
                doc   = celulas[col.get("id", 2)].strip() if "id" in col else ""
                cred  = limpar_valor(celulas[col.get("credito", 3)]) if "credito" in col and len(celulas) > col.get("credito", 3) else 0.0
                deb   = limpar_valor(celulas[col.get("debito",  4)]) if "debito"  in col and len(celulas) > col.get("debito", 4)  else 0.0

                if deb > 0:
                    tipo  = "pagar"
                    valor = deb
                elif cred > 0:
                    tipo  = "receber"
                    valor = cred
                else:
                    continue

            if valor <= 0:
                continue

            categoria = classificar(desc) if tipo == "pagar" else "Receita de serviços"

            transacoes.append({
                "data":      data_iso,
                "descricao": desc,
                "documento": doc,
                "valor":     round(valor, 2),
                "tipo":      tipo,          # "pagar" ou "receber"
                "categoria": categoria,
                "arquivo":   os.path.basename(caminho),
            })

        except Exception as e:
            continue

    return transacoes

def parse_xlsx_itau(caminho: str) -> list:
    """Lê Excel Itaú — detecta formato Entradas/Saídas ou extrato padrão."""
    try:
        import openpyxl
        wb = openpyxl.load_workbook(caminho, data_only=True)
        ws = wb.active

        # ── Detecta formato "Entradas/Saídas" Itaú ──────────────────────────────
        # Cabeçalho: Data | Lançamento | Razão Social | CPF/CNPJ | Valor (R$) | Saldo
        header_row = None
        col_data = col_lanc = col_rs = col_cnpj = col_valor = None

        for i, row in enumerate(ws.iter_rows(values_only=True)):
            vals = [str(c).strip() if c is not None else "" for c in row]
            linha_up = " ".join(vals).upper()
            if ("LANÇAMENTO" in linha_up or "LANCAMENTO" in linha_up) and "VALOR" in linha_up:
                for j, v in enumerate(vals):
                    vu = v.upper()
                    if "DATA" in vu and col_data is None:               col_data  = j
                    if ("LANÇAMENTO" in vu or "LANCAMENTO" in vu) and col_lanc is None: col_lanc = j
                    if ("RAZÃO SOCIAL" in vu or "RAZAO SOCIAL" in vu) and col_rs is None: col_rs = j
                    if ("CPF" in vu or "CNPJ" in vu) and col_cnpj is None: col_cnpj = j
                    if "VALOR" in vu and col_valor is None:              col_valor = j
                header_row = i
                break

        if header_row is not None and col_data is not None and col_valor is not None:
            transacoes = []
            for i, row in enumerate(ws.iter_rows(values_only=True)):
                if i <= header_row:
                    continue
                vals = [str(c).strip() if c is not None else "" for c in row]
                if not any(v for v in vals if v.strip()):
                    continue

                data_str = vals[col_data] if col_data < len(vals) else ""
                if not re.match(r"\d{2}/\d{2}/\d{4}", data_str):
                    continue
                data_iso = parse_data(data_str)
                if not data_iso:
                    continue

                lanc      = vals[col_lanc]  if col_lanc  is not None and col_lanc  < len(vals) else ""
                rs        = vals[col_rs]    if col_rs    is not None and col_rs    < len(vals) else ""
                valor_str = vals[col_valor] if col_valor is not None and col_valor < len(vals) else "0"

                try:
                    valor = abs(float(str(valor_str).replace(",", ".")))
                except Exception:
                    continue
                if valor <= 0:
                    continue

                # Descrição composta
                rs_clean = rs if rs not in ("None", "", "none") else ""
                desc = (lanc + " — " + rs_clean) if rs_clean else lanc

                # Nome arquivo sem extensão xlsx tmp
                arquivo_nome = os.path.basename(caminho)

                # Tipo: detecta débito por sinal negativo OU palavras-chave
                lanc_up = lanc.upper()
                if valor_str.startswith("-") or any(k in lanc_up for k in ("PAGAMENTO","DÉBITO","DEBITO","TARIFA","SAQUE","TRANSFERÊNCIA ENV","TED ENVIADA","PIX ENVIADO","BOLETO","DOC ENVIADO")):
                    tipo = "pagar"
                    categoria = classificar(desc)
                else:
                    tipo = "receber"
                    categoria = "Receita de serviços"

                transacoes.append({
                    "data":      data_iso,
                    "descricao": desc,
                    "documento": "",
                    "valor":     round(valor, 2),
                    "tipo":      tipo,
                    "categoria": categoria,
                    "arquivo":   arquivo_nome,
                })
            return transacoes

        # ── Fallback: converte para CSV e usa parser padrão ───────────────────────
        linhas_txt = []
        for row in ws.iter_rows(values_only=True):
            celulas = [str(c) if c is not None else "" for c in row]
            linhas_txt.append(";".join(celulas))
        import tempfile, uuid
        tmp = os.path.join(tempfile.gettempdir(), uuid.uuid4().hex + ".tmp.csv")
        with open(tmp, "w", encoding="utf-8") as f:
            f.write("\n".join(linhas_txt))
        result = parse_csv_itau(tmp)
        os.remove(tmp)
        return result

    except ImportError:
        print("  AVISO: openpyxl não instalado. Execute: pip install openpyxl")
        return []
    except Exception as e:
        print(f"  ERRO ao ler Excel: {e}")
        import traceback; traceback.print_exc()
        return []

# ─── Busca lançamentos existentes no Firebase via REST ────────────────────────

def buscar_existentes_firebase(firebase_config: dict) -> list:
    """
    Busca payables e receivables existentes via Firestore REST API.
    Retorna lista de {"data": "YYYY-MM-DD", "valor": float, "descricao": str}
    """
    import urllib.request, urllib.error
    project  = firebase_config["projectId"]
    api_key  = firebase_config["apiKey"]
    url = (
        f"https://firestore.googleapis.com/v1/projects/{project}"
        f"/databases/(default)/documents/dados/principal?key={api_key}"
    )
    try:
        req  = urllib.request.Request(url, headers={"Accept": "application/json"})
        resp = urllib.request.urlopen(req, timeout=10)
        raw  = resp.read().decode("utf-8")
        doc  = json.loads(raw)
        fields = doc.get("fields", {})

        def parse_array(field_name):
            arr = fields.get(field_name, {}).get("arrayValue", {}).get("values", [])
            result = []
            for item in arr:
                flds = item.get("mapValue", {}).get("fields", {})
                data_v = (flds.get("vencimento") or flds.get("data") or {})
                val_v  = (flds.get("valor") or {})
                desc_v = (flds.get("descricao") or flds.get("cliente") or {})
                data_str  = data_v.get("stringValue", "")
                desc_str  = desc_v.get("stringValue", "")
                val_num   = float(val_v.get("doubleValue") or val_v.get("integerValue") or 0)
                # Usa ano-mês (primeiros 7 chars de YYYY-MM-DD) para comparação mais flexível
                mes_str = data_str[:7] if len(data_str) >= 7 else data_str
                if mes_str and val_num > 0:
                    result.append({
                        "data":     mes_str,   # ano-mês ex: "2026-07"
                        "valor":    round(val_num, 2),
                        "descricao": desc_str
                    })
            return result

        existentes = parse_array("payables") + parse_array("receivables")
        print(f"  📡 Firebase: {len(existentes)} lançamentos existentes encontrados")
        return existentes

    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        print(f"  ⚠️  Firebase REST ({e.code}): {body[:200]}")
        return []
    except Exception as e:
        print(f"  ⚠️  Não foi possível buscar dados do Firebase: {e}")
        return []

# ─── Geração do HTML de revisão ───────────────────────────────────────────────

def uid_js():
    """Gera função JS para criar UIDs (compatível com o app)."""
    return "Math.random().toString(36).substr(2,9)+'_'+Date.now().toString(36)"

def gerar_html(transacoes: list, arquivos: list, existentes: list = None) -> str:
    categorias_pagar_json   = json.dumps(CATEGORIAS_PAGAR,   ensure_ascii=False)
    categorias_receber_json = json.dumps(CATEGORIAS_RECEBER, ensure_ascii=False)
    transacoes_json         = json.dumps(transacoes,         ensure_ascii=False)
    firebase_json           = json.dumps(FIREBASE_CONFIG,    ensure_ascii=False)
    existentes_json         = json.dumps(existentes or [],   ensure_ascii=False)

    total_pagar   = sum(t["valor"] for t in transacoes if t["tipo"] == "pagar"   and not t.get("duplicado"))
    total_receber = sum(t["valor"] for t in transacoes if t["tipo"] == "receber" and not t.get("duplicado"))
    n_pagar   = sum(1 for t in transacoes if t["tipo"] == "pagar"   and not t.get("duplicado"))
    n_receber = sum(1 for t in transacoes if t["tipo"] == "receber" and not t.get("duplicado"))
    n_dup     = sum(1 for t in transacoes if t.get("duplicado"))
    data_geracao = datetime.now().strftime("%d/%m/%Y %H:%M")
    arquivos_str = ", ".join(arquivos)

    dup_badge = f'<div class="badge" style="background:#b45309">⚠️ {n_dup} duplicatas</div>' if n_dup else ""
    html = f"""<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Revisão de Extrato — BJB Caldeiraria</title>
<style>
  *{{box-sizing:border-box;margin:0;padding:0}}
  body{{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f1f5f9;color:#1e293b;font-size:13px}}
  .header{{background:#19325a;color:#fff;padding:18px 24px;display:flex;align-items:center;gap:14px}}
  .header h1{{font-size:18px;font-weight:700}}
  .header small{{font-size:11px;color:#94a3b8;display:block;margin-top:2px}}
  .badges{{display:flex;gap:8px;margin-left:auto}}
  .badge{{background:rgba(255,255,255,.15);border-radius:6px;padding:6px 12px;font-size:12px;font-weight:600}}
  .badge.verde{{background:#16a34a}}
  .badge.vermelho{{background:#dc2626}}
  .container{{max-width:1200px;margin:24px auto;padding:0 16px}}
  .card{{background:#fff;border-radius:10px;box-shadow:0 1px 4px rgba(0,0,0,.08);margin-bottom:20px;overflow:hidden}}
  .card-header{{background:#f8fafc;border-bottom:1px solid #e2e8f0;padding:12px 16px;display:flex;align-items:center;gap:10px;font-weight:600;color:#334155}}
  .card-header .count{{background:#19325a;color:#fff;border-radius:999px;padding:2px 8px;font-size:11px}}
  table{{width:100%;border-collapse:collapse}}
  th{{background:#f8fafc;padding:8px 10px;text-align:left;font-size:11px;font-weight:600;color:#64748b;border-bottom:1px solid #e2e8f0;white-space:nowrap}}
  td{{padding:7px 10px;border-bottom:1px solid #f1f5f9;vertical-align:middle}}
  tr:last-child td{{border-bottom:none}}
  tr.pagar td.tipo-badge{{color:#dc2626;font-weight:600}}
  tr.receber td.tipo-badge{{color:#16a34a;font-weight:600}}
  tr.ignorado{{opacity:.4}}
  tr.ignorado td{{text-decoration:line-through}}
  .valor{{font-weight:700;font-variant-numeric:tabular-nums;text-align:right}}
  .valor.pagar{{color:#dc2626}}
  .valor.receber{{color:#16a34a}}
  select,input[type=text]{{border:1px solid #e2e8f0;border-radius:5px;padding:4px 7px;font-size:12px;width:100%;background:#fff;color:#1e293b}}
  select:focus,input:focus{{outline:2px solid #3b82f6;border-color:#3b82f6}}
  .btn{{display:inline-flex;align-items:center;gap:6px;padding:10px 20px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;border:none;transition:.15s}}
  .btn-primary{{background:#19325a;color:#fff}}
  .btn-primary:hover{{background:#0f2040}}
  .btn-primary:disabled{{background:#94a3b8;cursor:not-allowed}}
  .btn-secondary{{background:#f1f5f9;color:#334155;border:1px solid #e2e8f0}}
  .btn-secondary:hover{{background:#e2e8f0}}
  .btn-danger{{background:#fee2e2;color:#dc2626;border:1px solid #fca5a5}}
  .footer{{display:flex;gap:10px;padding:16px;background:#f8fafc;border-top:1px solid #e2e8f0;align-items:center;flex-wrap:wrap}}
  .status{{margin-left:auto;font-size:12px;color:#64748b}}
  .status.ok{{color:#16a34a;font-weight:600}}
  .status.erro{{color:#dc2626;font-weight:600}}
  .status.loading{{color:#f59e0b;font-weight:600}}
  .checkbox-col{{width:32px;text-align:center}}
  input[type=checkbox]{{width:15px;height:15px;cursor:pointer}}
  .info-box{{background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:14px 18px;margin-bottom:20px;font-size:12px;line-height:1.6;color:#1e40af}}
  .info-box strong{{display:block;margin-bottom:4px;font-size:13px}}
  .progress{{display:none;margin-top:8px;font-size:12px;color:#64748b}}
  #login-overlay{{position:fixed;inset:0;background:rgba(15,32,64,.92);display:flex;align-items:center;justify-content:center;z-index:9999}}
  .login-box{{background:#fff;border-radius:14px;padding:36px 40px;width:340px;box-shadow:0 8px 32px rgba(0,0,0,.25)}}
  .login-box h2{{font-size:18px;font-weight:700;color:#19325a;margin-bottom:4px}}
  .login-box p{{font-size:12px;color:#64748b;margin-bottom:20px}}
  .login-box label{{display:block;font-size:11px;font-weight:600;color:#475569;margin-bottom:4px;margin-top:12px}}
  .login-box input{{width:100%;border:1px solid #e2e8f0;border-radius:6px;padding:8px 10px;font-size:13px;box-sizing:border-box}}
  .login-box input:focus{{outline:2px solid #3b82f6;border-color:#3b82f6}}
  .login-erro{{color:#dc2626;font-size:12px;margin-top:8px;display:none}}
  #btn-login{{width:100%;margin-top:18px;padding:11px;background:#19325a;color:#fff;border:none;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer}}
  #btn-login:hover{{background:#0f2040}}
  #btn-login:disabled{{background:#94a3b8}}
  .card-dup .card-header{{background:#fef3c7;border-bottom:1px solid #fcd34d;color:#92400e}}
  .card-dup .card-header .count{{background:#b45309}}
  tr.dup-row td{{background:#fffbeb}}
  .warn-box{{background:#fef3c7;border:1px solid #fcd34d;border-radius:8px;padding:12px 16px;margin:0 16px 14px;font-size:12px;color:#92400e;line-height:1.6}}
  .warn-box strong{{display:block;margin-bottom:3px;font-size:13px}}
  .checking-badge{{display:inline-block;padding:3px 8px;border-radius:4px;font-size:11px;font-weight:600;background:#dbeafe;color:#1e40af;margin-left:8px}}
</style>
</head>
<body>

<!-- Overlay de autenticação -->
<div id="login-overlay">
  <div class="login-box">
    <h2>🔐 Acesso ao BJB Financeiro</h2>
    <p>Entre com sua conta para importar o extrato</p>
    <label>E-mail</label>
    <input type="email" id="login-email" placeholder="seu@email.com" autocomplete="email">
    <label>Senha</label>
    <input type="password" id="login-senha" placeholder="••••••••" autocomplete="current-password">
    <div class="login-erro" id="login-erro"></div>
    <button id="btn-login" onclick="fazerLogin()">Entrar</button>
  </div>
</div>

<div class="header">
  <div>
    <h1>🏭 BJB Caldeiraria — Revisão de Extrato Bancário</h1>
    <small>Gerado em {data_geracao} &nbsp;·&nbsp; Arquivos: {arquivos_str}</small>
  </div>
  <div class="badges">
    <div class="badge vermelho">⬇ {n_pagar} débitos &nbsp; R$ {total_pagar:,.2f}</div>
    <div class="badge verde">⬆ {n_receber} créditos &nbsp; R$ {total_receber:,.2f}</div>
    {dup_badge}
  </div>
</div>

<div class="container">

  <div id="status-verificacao" class="info-box" style="background:#eff6ff;border-color:#bfdbfe;color:#1e40af;font-weight:600">
    🔍 Conectando ao Firebase para verificar lançamentos existentes...
  </div>

  <div class="info-box">
    <strong>📋 Como usar esta página</strong>
    Revise as transações abaixo. Edite a categoria ou descrição se necessário.
    Desmarque o checkbox de qualquer lançamento que não deva ser importado.
    Quando estiver pronto, clique em <strong>"Inserir no BJB Financeiro"</strong>.
    Os dados serão inseridos diretamente no sistema, disponíveis para todos os usuários.
  </div>

  <!-- DÉBITOS (contas a pagar) -->
  <div class="card" id="card-pagar">
    <div class="card-header">
      ⬇ Contas a Pagar (débitos)
      <span class="count" id="count-pagar">{n_pagar}</span>
      <div style="margin-left:auto;display:flex;gap:8px">
        <button class="btn btn-secondary" onclick="selecionarTodos('pagar',true)" style="font-size:11px;padding:4px 10px">Todos</button>
        <button class="btn btn-secondary" onclick="selecionarTodos('pagar',false)" style="font-size:11px;padding:4px 10px">Nenhum</button>
      </div>
    </div>
    <table id="tabela-pagar">
      <thead><tr>
        <th class="checkbox-col"><input type="checkbox" checked onchange="toggleAll('pagar',this)"></th>
        <th>Data</th><th>Descrição Original</th><th>Descrição (editável)</th>
        <th>Categoria</th><th>Fornecedor</th><th class="valor">Valor R$</th>
      </tr></thead>
      <tbody id="tbody-pagar"></tbody>
    </table>
  </div>

  <!-- CRÉDITOS (contas a receber) -->
  <div class="card" id="card-receber">
    <div class="card-header">
      ⬆ Contas a Receber (créditos)
      <span class="count" id="count-receber">{n_receber}</span>
      <div style="margin-left:auto;display:flex;gap:8px">
        <button class="btn btn-secondary" onclick="selecionarTodos('receber',true)" style="font-size:11px;padding:4px 10px">Todos</button>
        <button class="btn btn-secondary" onclick="selecionarTodos('receber',false)" style="font-size:11px;padding:4px 10px">Nenhum</button>
      </div>
    </div>
    <table id="tabela-receber">
      <thead><tr>
        <th class="checkbox-col"><input type="checkbox" checked onchange="toggleAll('receber',this)"></th>
        <th>Data</th><th>Descrição Original</th><th>Cliente / Identificação</th>
        <th>Valor R$</th>
      </tr></thead>
      <tbody id="tbody-receber"></tbody>
    </table>
  </div>

  <!-- JÁ LANÇADOS — detectados via Firebase ao carregar -->
  <div class="card" id="card-ja" style="display:none">
    <div class="card-header" style="background:#f0fdf4;border-bottom:1px solid #86efac;color:#166534">
      ✅ Prováveis Lançamentos Já Existentes — Verificar
      <span class="count" id="count-ja" style="background:#16a34a">0</span>
      <div style="margin-left:auto;display:flex;gap:8px">
        <button class="btn btn-secondary" onclick="selecionarTodos('ja',true)" style="font-size:11px;padding:4px 10px">Todos</button>
        <button class="btn btn-secondary" onclick="selecionarTodos('ja',false)" style="font-size:11px;padding:4px 10px">Nenhum</button>
      </div>
    </div>
    <div class="warn-box" style="background:#f0fdf4;border-color:#86efac;color:#166534">
      <strong>✅ Estes lançamentos já podem estar no sistema</strong>
      Encontramos registros com a <strong>mesma data e mesmo valor</strong> no BJB Financeiro.
      Confirme se são o mesmo lançamento antes de inserir novamente. Por padrão estão <strong>desmarcados</strong>.
    </div>
    <table id="tabela-ja">
      <thead><tr>
        <th class="checkbox-col"><input type="checkbox" onchange="toggleAll('ja',this)"></th>
        <th>Data</th><th>Descrição Extrato</th><th>Já no Sistema</th>
        <th>Tipo</th><th>Categoria</th><th class="valor">Valor R$</th>
      </tr></thead>
      <tbody id="tbody-ja"></tbody>
    </table>
  </div>

  <!-- DUPLICATAS — seção condicional -->
  <div class="card card-dup" id="card-dup" style="display:none">
    <div class="card-header">
      ⚠️ Prováveis Duplicatas — Revisar Antes de Inserir
      <span class="count" id="count-dup">0</span>
      <div style="margin-left:auto;display:flex;gap:8px">
        <button class="btn btn-secondary" onclick="selecionarTodos('dup',true)" style="font-size:11px;padding:4px 10px">Todos</button>
        <button class="btn btn-secondary" onclick="selecionarTodos('dup',false)" style="font-size:11px;padding:4px 10px">Nenhum</button>
      </div>
    </div>
    <div class="warn-box">
      <strong>⚠️ Atenção — lançamentos com mesma data e valor</strong>
      Estes lançamentos foram detectados como possíveis duplicatas (mesma data e valor no extrato).
      Verifique se são lançamentos distintos ou repetidos. Por padrão estão <strong>desmarcados</strong>.
      Marque apenas os que deseja inserir.
    </div>
    <table id="tabela-dup">
      <thead><tr>
        <th class="checkbox-col"><input type="checkbox" onchange="toggleAll('dup',this)"></th>
        <th>Data</th><th>Descrição Original</th><th>Descrição (editável)</th>
        <th>Tipo</th><th>Categoria</th><th class="valor">Valor R$</th>
      </tr></thead>
      <tbody id="tbody-dup"></tbody>
    </table>
  </div>

  <!-- Rodapé com botão de inserção -->
  <div class="card">
    <div class="footer">
      <button class="btn btn-primary" id="btn-inserir" onclick="inserirNoSistema()">
        ✅ Inserir no BJB Financeiro
      </button>
      <button class="btn btn-secondary" onclick="window.print()">🖨 Imprimir</button>
      <div class="status" id="status-msg"></div>
    </div>
    <div class="progress" id="progress-bar">Inserindo lançamentos... aguarde.</div>
  </div>

</div>

<!-- Firebase SDK -->
<script src="https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js"></script>
<script src="https://www.gstatic.com/firebasejs/10.12.0/firebase-auth-compat.js"></script>
<script src="https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore-compat.js"></script>

<script>
const FIREBASE_CONFIG     = {firebase_json};
const CATEGORIAS_PAGAR    = {categorias_pagar_json};
const CATEGORIAS_RECEBER  = {categorias_receber_json};
const TRANSACOES          = {transacoes_json};
const EXISTENTES_FIREBASE = {existentes_json}; // lançamentos já no sistema

// Inicializa Firebase
firebase.initializeApp(FIREBASE_CONFIG);
const db      = firebase.firestore();
const auth    = firebase.auth();
const docRef  = db.collection("dados").doc("principal");

// Login
function fazerLogin() {{
  var email = document.getElementById('login-email').value.trim();
  var senha = document.getElementById('login-senha').value;
  var btn   = document.getElementById('btn-login');
  var erro  = document.getElementById('login-erro');
  if (!email || !senha) {{ erro.textContent = 'Preencha e-mail e senha.'; erro.style.display='block'; return; }}
  btn.disabled = true; btn.textContent = 'Entrando...';
  auth.signInWithEmailAndPassword(email, senha)
    .then(function() {{
      document.getElementById('login-overlay').style.display = 'none';
      verificarExistentes();
    }})
    .catch(function(e) {{
      erro.textContent = e.code === 'auth/wrong-password' || e.code === 'auth/invalid-credential'
        ? 'Senha incorreta.' : e.code === 'auth/user-not-found'
        ? 'E-mail não encontrado.' : 'Erro: ' + e.message;
      erro.style.display = 'block';
      btn.disabled = false; btn.textContent = 'Entrar';
    }});
}}

// Enter para login
document.addEventListener('keydown', function(e) {{
  if (e.key === 'Enter' && document.getElementById('login-overlay').style.display !== 'none') fazerLogin();
}});

function uid() {{
  return Math.random().toString(36).substr(2,9)+'_'+Date.now().toString(36);
}}

function formatBRL(v) {{
  return Number(v).toLocaleString('pt-BR', {{minimumFractionDigits:2, maximumFractionDigits:2}});
}}

function formatDataBR(iso) {{
  if(!iso) return '';
  var p = iso.split('-');
  return p[2]+'/'+p[1]+'/'+p[0];
}}

// ─── Renderiza tabelas ────────────────────────────────────────────────────────

function renderTabelas() {{
  var tbodyP   = document.getElementById('tbody-pagar');
  var tbodyR   = document.getElementById('tbody-receber');
  var tbodyDup = document.getElementById('tbody-dup');
  tbodyP.innerHTML = '';
  tbodyR.innerHTML = '';
  tbodyDup.innerHTML = '';

  // Separa normais de duplicatas
  var pagar     = TRANSACOES.filter(t=>t.tipo==='pagar'   && !t.duplicado);
  var receber   = TRANSACOES.filter(t=>t.tipo==='receber' && !t.duplicado);
  var duplicatas = TRANSACOES.filter(t=>t.duplicado);

  // Índice global para referenciar em inserirNoSistema()
  TRANSACOES.forEach(function(t,i){{ t._idx = i; }});

  pagar.forEach(function(t) {{
    var optsCateg = CATEGORIAS_PAGAR.map(c =>
      '<option value="'+c+'"'+(c===t.categoria?' selected':'')+'>'+c+'</option>'
    ).join('');
    var tr = document.createElement('tr');
    tr.className = 'pagar';
    tr.dataset.idx = t._idx;
    tr.dataset.tipo = 'pagar';
    tr.innerHTML =
      '<td class="checkbox-col"><input type="checkbox" checked class="chk" onchange="atualizarLinha(this)"></td>'+
      '<td>'+formatDataBR(t.data)+'</td>'+
      '<td style="color:#64748b;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+t.descricao+'">'+t.descricao+'</td>'+
      '<td><input type="text" class="desc-edit" value="'+t.descricao.substring(0,60)+'"></td>'+
      '<td><select class="categ-edit">'+optsCateg+'</select></td>'+
      '<td><input type="text" class="forn-edit" placeholder="Fornecedor (opcional)" value=""></td>'+
      '<td class="valor pagar">'+formatBRL(t.valor)+'</td>';
    tbodyP.appendChild(tr);
  }});

  receber.forEach(function(t) {{
    var tr = document.createElement('tr');
    tr.className = 'receber';
    tr.dataset.idx = t._idx;
    tr.dataset.tipo = 'receber';
    tr.innerHTML =
      '<td class="checkbox-col"><input type="checkbox" checked class="chk" onchange="atualizarLinha(this)"></td>'+
      '<td>'+formatDataBR(t.data)+'</td>'+
      '<td style="color:#64748b;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+t.descricao+'">'+t.descricao+'</td>'+
      '<td><input type="text" class="desc-edit" placeholder="Cliente / descrição" value="'+t.descricao.substring(0,60)+'"></td>'+
      '<td class="valor receber">'+formatBRL(t.valor)+'</td>';
    tbodyR.appendChild(tr);
  }});

  // Seção de duplicatas (desmarcadas por padrão)
  if (duplicatas.length > 0) {{
    document.getElementById('card-dup').style.display = 'block';
    document.getElementById('count-dup').textContent  = duplicatas.length;
    duplicatas.forEach(function(t) {{
      var isPagar = t.tipo === 'pagar';
      var optsCateg = isPagar
        ? CATEGORIAS_PAGAR.map(c => '<option value="'+c+'"'+(c===t.categoria?' selected':'')+'>'+c+'</option>').join('')
        : CATEGORIAS_RECEBER.map(c => '<option value="'+c+'">'+c+'</option>').join('');
      var tipoLabel = isPagar
        ? '<span style="color:#dc2626;font-weight:600">⬇ Débito</span>'
        : '<span style="color:#16a34a;font-weight:600">⬆ Crédito</span>';
      var tr = document.createElement('tr');
      tr.className = 'dup-row';
      tr.dataset.idx  = t._idx;
      tr.dataset.tipo = 'dup';
      tr.innerHTML =
        '<td class="checkbox-col"><input type="checkbox" class="chk" onchange="atualizarLinha(this)"></td>'+
        '<td>'+formatDataBR(t.data)+'</td>'+
        '<td style="color:#64748b;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+t.descricao+'">'+t.descricao+'</td>'+
        '<td><input type="text" class="desc-edit" value="'+t.descricao.substring(0,60)+'"></td>'+
        '<td>'+tipoLabel+'</td>'+
        '<td><select class="categ-edit">'+optsCateg+'</select></td>'+
        '<td class="valor '+(isPagar?'pagar':'receber')+'">'+formatBRL(t.valor)+'</td>';
      tbodyDup.appendChild(tr);
    }});
  }}

  // Seção "Já Lançados" — somente após verificarExistentes()
  var tbodyJa = document.getElementById('tbody-ja');
  if (tbodyJa) {{
    tbodyJa.innerHTML = '';
    var jaList = TRANSACOES.filter(t=>t._jaLancado && !t.duplicado);
    if (jaList.length > 0) {{
      document.getElementById('card-ja').style.display = 'block';
      document.getElementById('count-ja').textContent  = jaList.length;
      jaList.forEach(function(t) {{
        var isPagar = t.tipo === 'pagar';
        var optsCateg = isPagar
          ? CATEGORIAS_PAGAR.map(c => '<option value="'+c+'"'+(c===t.categoria?' selected':'')+'>'+c+'</option>').join('')
          : CATEGORIAS_RECEBER.map(c => '<option value="'+c+'">'+c+'</option>').join('');
        var tipoLabel = isPagar
          ? '<span style="color:#dc2626;font-weight:600">⬇ Débito</span>'
          : '<span style="color:#16a34a;font-weight:600">⬆ Crédito</span>';
        var tr = document.createElement('tr');
        tr.dataset.idx  = t._idx;
        tr.dataset.tipo = 'ja';
        tr.innerHTML =
          '<td class="checkbox-col"><input type="checkbox" class="chk" onchange="atualizarLinha(this)"></td>'+
          '<td>'+formatDataBR(t.data)+'</td>'+
          '<td style="max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+t.descricao+'">'+t.descricao+'</td>'+
          '<td style="color:#16a34a;font-size:11px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+t._descExistente+'">'+t._descExistente+'</td>'+
          '<td>'+tipoLabel+'</td>'+
          '<td><select class="categ-edit">'+optsCateg+'</select></td>'+
          '<td class="valor '+(isPagar?'pagar':'receber')+'">'+formatBRL(t.valor)+'</td>';
        tbodyJa.appendChild(tr);
      }});
    }}

    // Remove os "já lançados" das seções normais
    document.querySelectorAll('tr[data-tipo="pagar"], tr[data-tipo="receber"]').forEach(function(tr) {{
      var idx = parseInt(tr.dataset.idx);
      var t = TRANSACOES[idx];
      if (t && t._jaLancado) tr.remove();
    }});

    // Atualiza contadores
    document.getElementById('count-pagar').textContent   =
      document.querySelectorAll('tr[data-tipo="pagar"]').length;
    document.getElementById('count-receber').textContent =
      document.querySelectorAll('tr[data-tipo="receber"]').length;
  }} else {{
    // Atualiza contadores (antes da verificação)
    document.getElementById('count-pagar').textContent   = pagar.length;
    document.getElementById('count-receber').textContent = receber.length;
  }}
}}

function atualizarLinha(chk) {{
  var tr = chk.closest('tr');
  tr.classList.toggle('ignorado', !chk.checked);
}}

function toggleAll(tipo, checked) {{
  document.querySelectorAll('tr[data-tipo="'+tipo+'"] .chk').forEach(function(chk) {{
    chk.checked = checked;
    chk.closest('tr').classList.toggle('ignorado', !checked);
  }});
}}

function selecionarTodos(tipo, checked) {{ toggleAll(tipo, checked); }}

// ─── Inserir no Firebase ──────────────────────────────────────────────────────

async function inserirNoSistema() {{
  var btn = document.getElementById('btn-inserir');
  var statusEl = document.getElementById('status-msg');
  var progress = document.getElementById('progress-bar');

  btn.disabled = true;
  btn.textContent = '⏳ Inserindo...';
  statusEl.className = 'status loading';
  statusEl.textContent = 'Conectando ao Firebase...';
  progress.style.display = 'block';

  try {{
    // Lê o documento atual do Firebase
    var snap = await docRef.get();
    if (!snap.exists) {{
      throw new Error('Documento principal não encontrado no Firebase.');
    }}
    var data = snap.data();
    var payables   = data.payables   || [];
    var receivables= data.receivables|| [];

    // ─── Verifica se já existe lançamento com mesmo mês + valor ────────────────
    function jaExiste(arr, tipo, mes, valor) {{
      return arr.some(function(e) {{
        var eMes = (e.vencimento||e.data||'').substring(0,7);
        return eMes === mes && Math.abs(Number(e.valor||0) - valor) < 0.01;
      }});
    }}

    // ─── Função auxiliar: coleta linha e push SE não for duplicata ────────────
    function coletarLinha(tr, t) {{
      var chk = tr.querySelector('.chk');
      if (!chk || !chk.checked) return;
      var desc = tr.querySelector('.desc-edit').value.trim() || t.descricao;
      var cat  = tr.querySelector('.categ-edit') ? tr.querySelector('.categ-edit').value : (t.tipo==='pagar' ? t.categoria : 'Receita de serviços');
      var forn = tr.querySelector('.forn-edit') ? tr.querySelector('.forn-edit').value.trim() : '';
      var mes  = (t.data||'').substring(0,7);

      if (t.tipo === 'pagar') {{
        if (jaExiste(payables, 'pagar', mes, t.valor)) {{
          pulados++;
          tr.style.opacity = '0.3';
          tr.title = 'Já existe no sistema — pulado';
          return;
        }}
        payables.push({{
          id:           uid(),
          descricao:    desc.toUpperCase(),
          fornecedor:   forn,
          valor:        t.valor,
          vencimento:   t.data,
          categoria:    cat,
          tipoDespesa:  'variavel',
          status:       'pago',
          origem:       'extrato_bancario',
          observacao:   'Importado do extrato Itaú — '+t.arquivo,
          recorrente:   false
        }});
        inseridosPagar++;
      }} else {{
        if (jaExiste(receivables, 'receber', mes, t.valor)) {{
          pulados++;
          tr.style.opacity = '0.3';
          tr.title = 'Já existe no sistema — pulado';
          return;
        }}
        receivables.push({{
          id:         uid(),
          descricao:  desc.toUpperCase(),
          cliente:    desc.toUpperCase(),
          valor:      t.valor,
          vencimento: t.data,
          status:     'recebido',
          categoria:  cat,
          origem:     'extrato_bancario',
          observacao: 'Importado do extrato Itaú — '+t.arquivo
        }});
        inseridosReceber++;
      }}
    }}

    // Coleta lançamentos selecionados — Pagar normais
    var inseridosPagar = 0;
    var pulados = 0;
    document.querySelectorAll('tr[data-tipo="pagar"]').forEach(function(tr) {{
      coletarLinha(tr, TRANSACOES[parseInt(tr.dataset.idx)]);
    }});

    // Coleta lançamentos selecionados — Receber normais
    var inseridosReceber = 0;
    document.querySelectorAll('tr[data-tipo="receber"]').forEach(function(tr) {{
      coletarLinha(tr, TRANSACOES[parseInt(tr.dataset.idx)]);
    }});

    // Coleta duplicatas marcadas pelo usuário
    document.querySelectorAll('tr[data-tipo="dup"]').forEach(function(tr) {{
      coletarLinha(tr, TRANSACOES[parseInt(tr.dataset.idx)]);
    }});

    // Coleta "já lançados" marcados explicitamente pelo usuário
    document.querySelectorAll('tr[data-tipo="ja"]').forEach(function(tr) {{
      coletarLinha(tr, TRANSACOES[parseInt(tr.dataset.idx)]);
    }});

    if (inseridosPagar + inseridosReceber === 0) {{
      throw new Error('Nenhum lançamento selecionado para inserir.');
    }}

    progress.textContent = 'Salvando '+inseridosPagar+' débitos e '+inseridosReceber+' créditos...';

    // Grava no Firebase
    await docRef.update({{
      payables:    payables,
      receivables: receivables,
      atualizadoEm: firebase.firestore.FieldValue.serverTimestamp()
    }});

    statusEl.className = 'status ok';
    var msgOk = '✅ Inserido com sucesso! ' + inseridosPagar + ' conta(s) a pagar e ' + inseridosReceber + ' conta(s) a receber.';
    if (pulados > 0) msgOk += ' (' + pulados + ' já existiam no sistema e foram pulados)';
    statusEl.textContent = msgOk;
    btn.textContent = '✅ Inserido!';
    progress.style.display = 'none';

    setTimeout(function() {{
      if (confirm('Lançamentos inseridos no BJB Financeiro!\\n\\nDeseja abrir o sistema agora?')) {{
        window.open('https://bjb-financeiro.netlify.app', '_blank');
      }}
    }}, 500);

  }} catch(err) {{
    statusEl.className = 'status erro';
    statusEl.textContent = '❌ Erro: ' + (err.message || String(err));
    btn.disabled = false;
    btn.textContent = '✅ Inserir no BJB Financeiro';
    progress.style.display = 'none';
    console.error(err);
  }}
}}

// ─── Verifica existentes no Firebase ─────────────────────────────────────────

var JA_LANCADOS_IDX = new Set(); // índices de TRANSACOES que já existem

function verificarExistentes() {{
  var statusBar = document.getElementById('status-verificacao');

  // Usa dados embutidos pelo Python (sem leitura Firebase no browser)
  if (EXISTENTES_FIREBASE.length === 0) {{
    if (statusBar) statusBar.textContent = '⚠️ Dados do Firebase não disponíveis — verifique manualmente se há lançamentos duplicados.';
    statusBar.style.background = '#fef3c7';
    statusBar.style.borderColor = '#fcd34d';
    statusBar.style.color = '#92400e';
    renderTabelas();
    return;
  }}

  // Índice: "YYYY-MM|valor" → descrições existentes (mês + valor, mais flexível que data exata)
  var idx = {{}};
  EXISTENTES_FIREBASE.forEach(function(e) {{
    var mes = (e.data||'').substring(0,7); // "2026-07"
    var chave = mes + '|' + Number(e.valor||0).toFixed(2);
    if (!idx[chave]) idx[chave] = [];
    idx[chave].push(e.descricao || '');
  }});

  TRANSACOES.forEach(function(t) {{
    var mes = (t.data||'').substring(0,7);
    var chave = mes + '|' + Number(t.valor).toFixed(2);
    if (idx[chave]) {{
      t._jaLancado     = true;
      t._descExistente = idx[chave].join(' / ');
    }}
  }});

  var nJa = TRANSACOES.filter(function(t){{ return t._jaLancado && !t.duplicado; }}).length;
  if (statusBar) {{
    if (nJa > 0) {{
      statusBar.textContent = '⚠️ ' + nJa + ' lançamento(s) provavelmente já existem no sistema — verifique a seção verde abaixo.';
      statusBar.style.background = '#fef3c7';
      statusBar.style.borderColor = '#fcd34d';
      statusBar.style.color = '#92400e';
    }} else {{
      statusBar.textContent = '✅ Verificação concluída — nenhum lançamento duplicado encontrado no sistema.';
      statusBar.style.background = '#f0fdf4';
      statusBar.style.borderColor = '#86efac';
      statusBar.style.color = '#166534';
    }}
  }}

  renderTabelas();
}}

// Renderiza tabelas imediatamente (sem dados de existentes ainda)
renderTabelas();
// verificarExistentes() será chamada após login bem-sucedido
</script>
</body>
</html>"""
    return html

# ─── Main ──────────────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(description="Processa extratos Itaú para o BJB Financeiro")
    parser.add_argument("--pasta", default=PASTA_EXTRATOS,
                        help="Pasta onde ficam os extratos (padrão: Desktop\\Extratos BJB)")
    parser.add_argument("--saida", default=PASTA_SAIDA,
                        help="Pasta onde o HTML de revisão será salvo")
    args = parser.parse_args()

    pasta       = Path(args.pasta)
    pasta_proc  = Path(PASTA_PROCESSADO)
    pasta_saida = Path(args.saida)

    # Cria as pastas se não existirem
    pasta.mkdir(parents=True, exist_ok=True)
    pasta_proc.mkdir(parents=True, exist_ok=True)

    # Busca arquivos CSV e Excel
    arquivos = (
        list(pasta.glob("*.csv")) +
        list(pasta.glob("*.CSV")) +
        list(pasta.glob("*.xlsx")) +
        list(pasta.glob("*.xls"))
    )

    if not arquivos:
        print(f"\n📂 Nenhum extrato encontrado em: {pasta}")
        print(f"   Coloque os arquivos CSV ou Excel do Itaú nessa pasta e execute novamente.")
        print(f"\n   Pasta monitorada: {pasta}")
        return

    print(f"\n🏭 BJB Caldeiraria — Processador de Extratos Itaú")
    print(f"{'='*55}")
    print(f"📂 Pasta: {pasta}")
    print(f"📄 Arquivos encontrados: {len(arquivos)}")

    todas_transacoes = []
    arquivos_processados = []

    for arq in arquivos:
        print(f"\n  Lendo: {arq.name}")
        ext = arq.suffix.lower()
        if ext in (".xlsx", ".xls"):
            trans = parse_xlsx_itau(str(arq))
        else:
            trans = parse_csv_itau(str(arq))

        print(f"    → {len(trans)} transações encontradas")
        for t in trans:
            tipo_icon = "⬇" if t["tipo"] == "pagar" else "⬆"
            print(f"      {tipo_icon} {t['data']}  R$ {t['valor']:>10,.2f}  {t['descricao'][:40]}")

        todas_transacoes.extend(trans)
        arquivos_processados.append(arq.name)

    if not todas_transacoes:
        print("\n⚠️  Nenhuma transação válida encontrada.")
        print("   Verifique se o arquivo é um extrato Itaú em formato CSV ou Excel.")
        return

    n_pagar   = sum(1 for t in todas_transacoes if t["tipo"] == "pagar")
    n_receber = sum(1 for t in todas_transacoes if t["tipo"] == "receber")
    total_deb = sum(t["valor"] for t in todas_transacoes if t["tipo"] == "pagar")
    total_cred= sum(t["valor"] for t in todas_transacoes if t["tipo"] == "receber")

    print(f"\n{'='*55}")
    print(f"  Total de transações: {len(todas_transacoes)}")
    print(f"  ⬇  Débitos  (a pagar):  {n_pagar:>4}  →  R$ {total_deb:>12,.2f}")
    print(f"  ⬆  Créditos (a receber):{n_receber:>4}  →  R$ {total_cred:>12,.2f}")
    print(f"{'='*55}")

    # Detecta duplicatas: mesma data + mesmo valor + mesmo tipo dentro do extrato
    from collections import Counter
    chaves_dup = [(t["data"], round(t["valor"], 2), t["tipo"]) for t in todas_transacoes]
    contagem_dup = Counter(chaves_dup)
    for t in todas_transacoes:
        chave = (t["data"], round(t["valor"], 2), t["tipo"])
        t["duplicado"] = contagem_dup[chave] > 1

    n_dup = sum(1 for t in todas_transacoes if t["duplicado"])
    if n_dup:
        print(f"  ⚠️  Duplicatas detectadas: {n_dup} lançamentos separados para revisão")

    # Busca lançamentos existentes no Firebase para cruzamento
    print("\n  🔍 Buscando lançamentos existentes no Firebase...")
    existentes_firebase = buscar_existentes_firebase(FIREBASE_CONFIG)

    # Gera HTML de revisão
    html = gerar_html(todas_transacoes, arquivos_processados, existentes_firebase)
    ts = datetime.now().strftime("%Y%m%d_%H%M")
    nome_html = f"revisao_extrato_{ts}.html"
    caminho_html = pasta_saida / nome_html

    with open(caminho_html, "w", encoding="utf-8") as f:
        f.write(html)

    print(f"\n✅ Página de revisão gerada:")
    print(f"   {caminho_html}")
    print(f"\n🌐 Abrindo no navegador para revisão...")

    webbrowser.open(str(caminho_html))

    # Move arquivos processados para subpasta
    for arq in arquivos:
        dest = pasta_proc / arq.name
        try:
            arq.rename(dest)
            print(f"   Arquivo movido para Processados: {arq.name}")
        except Exception as e:
            print(f"   Aviso: não foi possível mover {arq.name}: {e}")

    print(f"\n📋 Próximos passos:")
    print(f"   1. Revise as transações na página aberta no navegador")
    print(f"   2. Edite categorias ou descrições se necessário")
    print(f"   3. Desmarque lançamentos que não devem ser importados")
    print(f"   4. Clique em 'Inserir no BJB Financeiro'")

if __name__ == "__main__":
    main()
