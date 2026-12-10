# Conector do Painel Financeiro BJB para o Claude

Este conector deixa o Claude **ler** o caixa e as contas do painel e **lançar novas contas a pagar** (por exemplo, boletos que chegam por e-mail). Ele **não apaga e não altera** nenhum lançamento existente.

Ferramentas:

| Ferramenta | O que faz |
|---|---|
| `resumo_caixa` | Saldo atual, totais pendentes, vencidas e projeção dos próximos 30 dias |
| `listar_contas_pagar` | Lista contas a pagar (filtros: status, período, busca) |
| `listar_contas_receber` | Lista contas a receber (mesmos filtros) |
| `listar_fornecedores` | Lista fornecedores cadastrados |
| `criar_conta_pagar` | Lança uma conta a pagar **pendente**; recusa se parecer duplicada |

Cada conta lançada pelo conector fica com `origem: "claude-conector"`, e o painel registra `atualizadoPor: claude-conector`.

## Como funciona

- Roda como uma função do Netlify num **site separado** do painel (o painel continua igual).
- Lê e grava no mesmo Firestore do painel (`arquivos_orc/dadosv2_*`), no mesmo formato. A gravação é feita numa transação, então não atropela uma alteração feita ao mesmo tempo no painel.
- Usa uma conta de serviço do Firebase, guardada só nas variáveis do Netlify. As regras de segurança do Firestore **não precisam mudar**.
- Só responde para quem tem o endereço com o token secreto: `https://<site>.netlify.app/mcp/<MCP_TOKEN>`.

## Passo a passo (feito pelo dono)

1. **Credencial do Firebase**: Firebase Console → projeto `bjb-financeiro` → ⚙️ Configurações do projeto → Contas de serviço → *Gerar nova chave privada*. Baixa um arquivo `.json`. Guarde-o com cuidado e não envie para ninguém.
2. **Site novo no Netlify**: *Add new site → Import an existing project* → GitHub → `bjb-financeiro`. Em **Base directory** coloque `conector-mcp`. O resto o arquivo `netlify.toml` já preenche.
3. **Variáveis** (Site configuration → Environment variables), digitadas por você:
   - `FIREBASE_SERVICE_ACCOUNT`: cole o conteúdo inteiro do arquivo `.json` do passo 1.
   - `MCP_TOKEN`: uma sequência aleatória de pelo menos 32 letras e números (por exemplo, gerada por um gerenciador de senhas).
   Depois, *Deploys → Trigger deploy*.
4. **No Claude**: Configurações → Conectores → *Adicionar conector personalizado*. Nome: `Painel Financeiro BJB`. URL: `https://<nome-do-site>.netlify.app/mcp/<MCP_TOKEN>`. Sem OAuth.

Quem tiver esse endereço completo consegue ler e lançar contas, então trate-o como uma senha. Para trocar o acesso, mude `MCP_TOKEN` no Netlify e atualize o endereço no Claude. Para cortar de vez, apague a chave da conta de serviço no Firebase.

## Testes

```
cd conector-mcp
npm install
npm test
```

O `npm test` também roda no build do Netlify: se algum teste falhar, o site não é publicado.
