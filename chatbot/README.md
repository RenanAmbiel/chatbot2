# Chatbot em Node.js

Servidor HTTP sem dependências externas para importar um único domínio e responder usando somente o conteúdo encontrado nele. Requer Node.js 18 ou mais recente.

## Executar

```bash
npm start
```

O servidor ficará disponível em `http://localhost:3000`.

## Importar seu site

Com o servidor rodando, faça uma importação inicial:

```bash
curl -X POST http://localhost:3000/import -H "Content-Type: application/json" -d "{\"url\":\"https://seu-dominio.com\"}"
```

O crawler segue apenas links do mesmo domínio e pode visitar no máximo 100 páginas. Altere esse limite com `MAX_PAGES`.

## Testar

```bash
curl -X POST http://localhost:3000/chat -H "Content-Type: application/json" -d "{\"message\":\"Qual é o preço do produto?\"}"
```

Resposta esperada:

```json
{"reply":"... (Fonte: https://seu-dominio.com/produto)"}
```

Se a informação não estiver nas páginas importadas, o chatbot informa que não a encontrou. A importação precisa ser refeita quando o site mudar.

Para desenvolvimento, use `npm run dev` e o Node reiniciará o servidor ao detectar alterações.