# Games 4Life

A loja serve o catálogo, o carrinho e a integração Pix com a Fruitfy pelo mesmo servidor Node.js. O projeto usa Node.js 20 ou superior e não tem dependências externas.

## Rodar localmente

Execute `npm start` e abra `http://127.0.0.1:3000`. Para testar o checkout sem gerar cobrança, execute `PIX_MODE=demo npm start`. Nesse modo, coloque GTA 4 e Resident Evil 4 no carrinho para testar o pedido de R$ 12,58.

## Publicar na Hostinger pelo GitHub

1. No hPanel, crie um **aplicativo Node.js**, selecione **Importar do GitHub** e autorize o repositório.
2. Selecione a branch `main` e use a raiz do repositório como diretório do aplicativo. O projeto não exige etapa de build.
3. Use Node.js 20 ou superior. Quando o painel solicitar o arquivo de entrada, informe `server.mjs`. Quando solicitar o comando de inicialização, use `npm start`.
4. Nas variáveis de ambiente do aplicativo, configure `HOST=0.0.0.0`. O servidor usa a porta fornecida pela plataforma por meio de `PORT`.
5. Para o primeiro deploy, configure `PIX_MODE=demo`. Depois de verificar o catálogo e o carrinho, configure no painel `FRUITFY_STORE_ID`, `FRUITFY_TOKEN` e `PIX_MODE=live` para testar uma cobrança real. Insira o token no painel, fora do repositório.
6. Abra a URL HTTPS do aplicativo. Verifique a vitrine e as capas; depois teste o carrinho com os dois jogos vinculados. A conexão com a Fruitfy em produção ainda precisa ser verificada.

O checkout cria uma cobrança por carrinho. Outros jogos precisam dos seus respectivos IDs Fruitfy em `catalog.json`. A confirmação é consultada na API; o projeto não faz entrega automática.
