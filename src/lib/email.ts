import "server-only";

import { ativo, configGeral, type Valores } from "@/lib/config";
import { db } from "@/lib/db";

export class EmailIndisponivel extends Error {}

/** Provedores com a API do Resend (POST /emails): o MillionSend é compatível. */
const PROVEDORES: Record<string, { nome: string; base: (v: Valores) => string; remetentePadrao?: string }> = {
  resend: { nome: "Resend", base: () => "https://api.resend.com", remetentePadrao: "onboarding@resend.dev" },
  millionsend: { nome: "MillionSend", base: () => "https://api.millionsend.com" },
  millionsend_self: { nome: "MillionSend", base: (v) => String(v.url ?? "").trim().replace(/\/+$/, "") },
};

/**
 * Envia pelo provedor ativo em Conexões → E-mail. `via` força um provedor
 * (o teste de Conexões usa para conferir o que acabou de ser salvo).
 */
export async function enviarEmail(para: string, assunto: string, html: string, via?: { id: string; valores: Valores }) {
  const r = via ?? (await ativo("email"));
  if (!r?.valores.apiKey) throw new EmailIndisponivel("E-mail não configurado (Conexões → E-mail).");
  const p = PROVEDORES[r.id];
  if (!p) throw new EmailIndisponivel(`Provedor de e-mail desconhecido: ${r.id}.`);
  const base = p.base(r.valores);
  if (!/^https?:\/\//.test(base)) throw new EmailIndisponivel(`Falta a URL da API do ${p.nome} (Conexões → E-mail).`);
  const { nomeSistema } = await configGeral();
  const remetente = String(r.valores.remetente || (p.remetentePadrao ? `${nomeSistema} <${p.remetentePadrao}>` : ""));
  if (!remetente) throw new EmailIndisponivel(`Falta o remetente do ${p.nome} (Conexões → E-mail).`);
  const resp = await fetch(`${base}/emails`, {
    method: "POST",
    headers: { authorization: `Bearer ${r.valores.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: remetente,
      to: [para],
      subject: assunto,
      html: `<div style="font:15px/1.6 -apple-system,Segoe UI,sans-serif;color:#151515;max-width:520px">${html}<p style="color:#777;font-size:13px;margin-top:32px">${nomeSistema}</p></div>`,
    }),
    signal: AbortSignal.timeout(15_000),
    // Redirecionar é sinal de URL errada (o painel manda para /login); não seguir evita um falso "enviado".
    redirect: "manual",
  });
  const corpo = await resp.text();
  if (resp.status >= 300 && resp.status < 400) throw new Error(`${p.nome} redirecionou para ${resp.headers.get("location") ?? "outra página"}: essa URL parece ser o painel, não a API.`);
  if (!resp.ok) throw new Error(`${p.nome} respondeu ${resp.status}: ${corpo.slice(0, 200)}`);
  // A API devolve {"id": "..."}; HTML ou JSON sem id quer dizer que nada foi enviado.
  let id: unknown;
  try {
    id = (JSON.parse(corpo) as { id?: unknown }).id;
  } catch {}
  if (typeof id !== "string" || !id) throw new Error(`${p.nome} não confirmou o envio (resposta sem id). Confira se a URL é a da API.`);
}

/** Aviso para todos os usuários do painel (pagamento recebido etc.). */
export async function enviarEmailAdmin(assunto: string, html: string) {
  const usuarios = await db.usuario.findMany({ select: { email: true } });
  for (const u of usuarios) await enviarEmail(u.email, assunto, html);
}
