import http from "node:http";
import https from "node:https";

const port = Number(process.env.PORT) || 3000;
const configuredSiteUrl = process.env.SITE_URL || "";
const maxPages = Number(process.env.MAX_PAGES) || 100;
const pageIndex = new Map();
const conversations = new Map();

const stopWords = new Set([
  "a", "ainda", "ao", "aos", "as", "ate", "com", "como", "da", "das", "de", "do", "dos",
  "e", "em", "essa", "esse", "esta", "este", "eu", "foi", "ha", "isso", "isto", "ja", "mais",
  "mas", "me", "na", "nas", "no", "nos", "o", "os", "ou", "para", "por", "qual", "que", "se",
  "sem", "ser", "seu", "sua", "tem", "um", "uma", "voce"
]);

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  response.end(JSON.stringify(payload));
}

function normalizeText(value) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stemPortuguese(word) {
  return word
    .replace(/(mente|coes|cao|oes|es|s)$/g, "")
    .replace(/(ando|endo|indo|ar|er|ir)$/g, "")
    .replace(/(o|a|os|as)$/g, "");
}

function tokenize(value) {
  return normalizeText(value)
    .split(" ")
    .filter((word) => word.length > 2 && !stopWords.has(word))
    .map(stemPortuguese);
}

function wordDistance(first, second) {
  if (first === second) return 0;
  if (Math.abs(first.length - second.length) > 2) return 99;
  const distances = Array.from({ length: first.length + 1 }, (_, index) => [index]);
  for (let column = 1; column <= second.length; column++) distances[0][column] = column;
  for (let row = 1; row <= first.length; row++) {
    for (let column = 1; column <= second.length; column++) {
      distances[row][column] = Math.min(
        distances[row - 1][column] + 1,
        distances[row][column - 1] + 1,
        distances[row - 1][column - 1] + (first[row - 1] === second[column - 1] ? 0 : 1)
      );
    }
  }
  return distances[first.length][second.length];
}

function expandQuery(message, history) {
  const question = history.length > 0 ? `${history.at(-1)} ${message}` : message;
  const words = tokenize(question);
  const vocabulary = new Set();
  for (const page of pageIndex.values()) {
    for (const word of tokenize(page.text)) vocabulary.add(word);
  }
  return words.map((word) => {
    if (vocabulary.has(word)) return word;
    const nearMatch = [...vocabulary].find((candidate) => wordDistance(word, candidate) <= (word.length > 5 ? 2 : 1));
    return nearMatch || word;
  });
}

function relevantSnippet(text, queryWords) {
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  const ranked = sentences.map((sentence) => ({
    sentence,
    score: queryWords.reduce((total, word) => total + (tokenize(sentence).includes(word) ? 1 : 0), 0)
  }));
  const selected = ranked
    .filter((item) => item.score > 0)
    .sort((first, second) => second.score - first.score)
    .slice(0, 3)
    .map((item) => item.sentence.trim());
  return (selected.length > 0 ? selected.join(" ") : text.slice(0, 400)).slice(0, 700);
}

function getConversationalReply(message, history) {
  const normalizedMessage = normalizeText(message);
  const previousMessage = history.at(-1) || "";

  if (/^(oi|ola|alo|bom dia|boa tarde|boa noite)$/.test(normalizedMessage)) {
    return "Ola! Posso responder perguntas sobre a Inovageo usando o conteudo do site. O que voce gostaria de saber?";
  }

  if (/\b(obrigad|valeu|agradec)\b/.test(normalizedMessage)) {
    return "Por nada! Posso ajudar com mais alguma informacao sobre a Inovageo?";
  }

  if (/^(tchau|ate mais|ate logo|falou)$/.test(normalizedMessage)) {
    return "Ate mais!";
  }

  if (/\b(ajud|pode fazer|o que voce faz|como funciona)\b/.test(normalizedMessage)) {
    return "Posso pesquisar no conteudo importado do site e responder sobre servicos, produtos, empresa e formas de contato. Pergunte o que precisar.";
  }

  if (/^(e voce|e vc|tudo bem)$/.test(normalizedMessage) && previousMessage) {
    return "Estou bem e pronto para pesquisar informacoes da Inovageo para voce.";
  }

  return null;
}

function extractPageText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function collectLinks(html, pageUrl, siteOrigin) {
  const links = [];
  const linkPattern = /href\s*=\s*["']([^"']+)["']/gi;
  let match;

  while ((match = linkPattern.exec(html)) !== null) {
    try {
      const url = new URL(match[1], pageUrl);
      if (["http:", "https:"].includes(url.protocol) && url.origin === siteOrigin) {
        url.hash = "";
        links.push(url.toString());
      }
    } catch {
      // Ignora links inválidos.
    }
  }

  return links;
}

function fetchPage(pageUrl, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(pageUrl);
    const client = parsedUrl.protocol === "https:" ? https : http;
    const request = client.get(pageUrl, { headers: { "User-Agent": "ChatbotSiteIndexer/1.0" } }, (response) => {
      const redirectUrl = response.headers.location;
      if (redirectUrl && response.statusCode >= 300 && response.statusCode < 400 && redirectCount < 5) {
        response.resume();
        resolve(fetchPage(new URL(redirectUrl, pageUrl).toString(), redirectCount + 1));
        return;
      }

      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({
        ok: response.statusCode >= 200 && response.statusCode < 300,
        status: response.statusCode || 0,
        contentType: response.headers["content-type"] || "",
        text: async () => body
      }));
    });
    request.on("error", reject);
  });
}

async function crawlSite(siteUrl) {
  const startUrl = new URL(siteUrl);
  const pending = [startUrl.toString()];
  const visited = new Set();
  const pages = new Map();

  while (pending.length > 0 && pages.size < maxPages) {
    const currentUrl = pending.shift();
    if (visited.has(currentUrl)) continue;
    visited.add(currentUrl);

    try {
      const pageResponse = await fetchPage(currentUrl);
      const contentType = pageResponse.contentType;
      if (!pageResponse.ok || !contentType.includes("text/html")) continue;

      const html = await pageResponse.text();
      const text = extractPageText(html);
      if (text) pages.set(currentUrl, { url: currentUrl, text, normalized: normalizeText(text) });

      for (const link of collectLinks(html, currentUrl, startUrl.origin)) {
        if (!visited.has(link) && !pending.includes(link)) pending.push(link);
      }
    } catch (error) {
      console.error(`Falha ao importar ${currentUrl}: ${error.message}`);
    }
  }

  pageIndex.clear();
  for (const [url, page] of pages) pageIndex.set(url, page);
  return { domain: startUrl.origin, pages: pages.size };
}

function getBotReply(message, sessionId = "default") {
  const history = conversations.get(sessionId) || [];
  const conversationalReply = getConversationalReply(message, history);
  if (conversationalReply) {
    conversations.set(sessionId, [...history, message].slice(-4));
    return conversationalReply;
  }

  if (pageIndex.size === 0) {
    return "Ainda nao tenho uma base do site para consultar. Importe o site primeiro pelo endpoint POST /import e depois faca sua pergunta.";
  }

  const queryWords = expandQuery(message, history);
  const matches = [...pageIndex.values()]
    .map((page) => ({
      ...page,
      score: queryWords.reduce((score, word) => {
        const occurrences = tokenize(page.text).filter((pageWord) => pageWord === word).length;
        return score + Math.min(occurrences, 3);
      }, 0) + (queryWords.some((word) => tokenize(page.url).includes(word)) ? 2 : 0)
    }))
    .filter((page) => page.score > 0)
    .sort((first, second) => second.score - first.score)
    .slice(0, 2);

  if (matches.length === 0) {
    return "Não encontrei essa informação no conteúdo importado do site.";
  }

  const bestMatch = matches[0];
  const answer = relevantSnippet(bestMatch.text, queryWords)
    .split(/(?<=[.!?])\s+/)[0]
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 320);
  const reply = `${answer}\n${bestMatch.url}`;
  conversations.set(sessionId, [...history, message].slice(-4));
  return reply;
}

const server = http.createServer(async (request, response) => {
  if (request.method === "OPTIONS") {
    sendJson(response, 204, {});
    return;
  }

  if (request.method === "GET" && request.url === "/") {
    sendJson(response, 200, {
      name: "Chatbot API",
      status: "online",
      indexedPages: pageIndex.size,
      endpoints: ["POST /import", "POST /chat"]
    });
    return;
  }

  if (request.method === "POST" && request.url === "/import") {
    try {
      let body = "";
      for await (const chunk of request) body += chunk;
      const requestedUrl = JSON.parse(body || "{}").url || configuredSiteUrl;
      if (!requestedUrl) {
        sendJson(response, 400, { error: "Informe o domínio no campo 'url' ou use SITE_URL." });
        return;
      }
      if (/SEU-DOMINIO/i.test(requestedUrl)) {
        sendJson(response, 400, { error: "Substitua o endereço de exemplo pela URL real do site da Inovageo." });
        return;
      }
      const result = await crawlSite(requestedUrl);
      if (result.pages === 0) {
        sendJson(response, 422, {
          error: "Nenhuma página HTML foi encontrada nessa URL. Verifique o endereço, o protocolo https:// e se o site está acessível.",
          ...result
        });
        return;
      }
      sendJson(response, 200, { message: "Site importado com sucesso.", ...result });
    } catch {
      sendJson(response, 400, { error: "Não foi possível importar o site. Use uma URL http(s) válida." });
    }
    return;
  }

  if (request.method === "POST" && request.url === "/chat") {
    try {
      let body = "";

      for await (const chunk of request) {
        body += chunk;
        if (body.length > 1_000_000) {
          sendJson(response, 413, { error: "Mensagem muito grande." });
          return;
        }
      }

      const { message, sessionId = "default" } = JSON.parse(body || "{}");

      if (typeof message !== "string" || message.trim() === "") {
        sendJson(response, 400, {
          error: "O campo 'message' deve ser um texto não vazio."
        });
        return;
      }

      sendJson(response, 200, {
        reply: getBotReply(message.trim(), String(sessionId))
      });
    } catch {
      sendJson(response, 400, { error: "JSON inválido." });
    }

    return;
  }

  sendJson(response, 404, { error: "Rota não encontrada." });
});

server.listen(port, () => {
  console.log(`Chatbot rodando em http://localhost:${port}`);
});