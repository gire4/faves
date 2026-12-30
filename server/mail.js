// Envio de e-mails do Faves (recuperação de senha e verificação de conta).
// Usa a API HTTP da Brevo (grátis, 300 e-mails por dia, só precisa confirmar o remetente)
// ou da Resend. Sem chave, o servidor funciona normalmente e avisa que o e-mail não está ligado.
//
//   BREVO_API_KEY  chave da Brevo (app.brevo.com > SMTP & API > API Keys)
//   RESEND_API_KEY chave da Resend (resend.com), usada se a Brevo não estiver configurada
//   MAIL_FROM      remetente, ex.: "Faves <voce@gmail.com>" (precisa estar confirmado no serviço)

const FROM_RE = /^\s*(?:(.*?)\s*<\s*([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)\s*>|([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+))\s*$/;

export function parseFrom(v) {
  const m = FROM_RE.exec(String(v || ''));
  if (!m) return null;
  const email = (m[2] || m[3]).toLowerCase();
  const name = (m[1] || '').replace(/^"|"$/g, '').replace(/[<>"\r\n]/g, '').trim().slice(0, 60) || 'Faves';
  return { name, email };
}

export function makeMailer({ brevoKey, resendKey, from, fetchFn = globalThis.fetch, brevoBase = 'https://api.brevo.com', resendBase = 'https://api.resend.com' } = {}) {
  const sender = parseFrom(from);
  const brevo = String(brevoKey || '').trim(), resend = String(resendKey || '').trim();
  const src = sender && brevo ? 'brevo' : sender && resend ? 'resend' : null;
  if ((brevo || resend) && !sender) console.error('MAIL_FROM ausente ou inválido: o envio de e-mails fica desligado.');

  async function send({ to, subject, html, text }) {
    if (!src) throw new Error('E-mail não configurado.');
    let r;
    if (src === 'brevo') {
      r = await fetchFn(brevoBase + '/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': brevo, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ sender, to: [{ email: to }], subject, htmlContent: html, textContent: text }),
      });
    } else {
      r = await fetchFn(resendBase + '/emails', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + resend, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: `${sender.name} <${sender.email}>`, to: [to], subject, html, text }),
      });
    }
    if (!r.ok) {
      let detail = '';
      try { detail = (await r.text()).slice(0, 200); } catch {}
      throw new Error(`Falha ao enviar e-mail (${src} ${r.status}) ${detail}`);
    }
  }
  return { on: !!src, src, send };
}

// ---------- textos dos e-mails ----------
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function layout(title, intro, button, link, outro) {
  const html = `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f5f3fb;font-family:Arial,Helvetica,sans-serif;color:#1f1d2b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fff;border-radius:16px;padding:32px">
<tr><td style="font-size:26px;font-weight:800;letter-spacing:-.5px">faves<span style="color:#8b5cf6">.</span></td></tr>
<tr><td style="padding-top:18px;font-size:20px;font-weight:700">${esc(title)}</td></tr>
<tr><td style="padding-top:10px;font-size:15px;line-height:1.5;color:#4b4860">${esc(intro)}</td></tr>
<tr><td style="padding:24px 0"><a href="${esc(link)}" style="display:inline-block;background:#8b5cf6;color:#fff;text-decoration:none;font-weight:700;padding:13px 22px;border-radius:999px">${esc(button)}</a></td></tr>
<tr><td style="font-size:13px;line-height:1.5;color:#6b6880">${esc(outro)}</td></tr>
<tr><td style="padding-top:14px;font-size:12px;color:#8a879c;word-break:break-all">Se o botão não funcionar, copie este endereço no navegador:<br>${esc(link)}</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${title}\n\n${intro}\n\n${button}: ${link}\n\n${outro}`;
  return { html, text };
}
export function resetMail(username, link) {
  return { subject: 'Redefina sua senha do Faves', ...layout('Redefinir sua senha', `Olá, @${username}! Recebemos um pedido para redefinir a senha da sua conta no Faves.`, 'Criar nova senha', link, 'O link vale por 1 hora e só pode ser usado uma vez. Se não foi você, ignore este e-mail: sua senha continua a mesma.') };
}
export function verifyMail(username, link) {
  return { subject: 'Confirme seu e-mail no Faves', ...layout('Confirme seu e-mail', `Olá, @${username}! Confirme que este e-mail é seu. Contas verificadas são mais seguras e podem recuperar a senha se você esquecer.`, 'Confirmar e-mail', link, 'O link vale por 24 horas. Se você não criou uma conta no Faves, ignore este e-mail.') };
}
export function supportMail(question, reply) {
  const p = t => esc(t).replace(/\n/g, '<br>');
  const end = 'Este e-mail é automático e não recebe respostas. Para continuar a conversa, envie outra mensagem pela página Suporte do Faves. Nunca pedimos sua senha.';
  return {
    subject: 'Resposta do suporte do Faves',
    html: `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f5f3fb;font-family:Arial,Helvetica,sans-serif;color:#1f1d2b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fff;border-radius:16px;padding:32px">
<tr><td style="font-size:26px;font-weight:800;letter-spacing:-.5px">faves<span style="color:#8b5cf6">.</span></td></tr>
<tr><td style="padding-top:18px;font-size:20px;font-weight:700">Resposta do suporte</td></tr>
<tr><td style="padding-top:10px;font-size:15px;line-height:1.5">${p(reply)}</td></tr>
<tr><td style="padding-top:24px;font-size:13px;line-height:1.5;color:#6b6880"><b>Sua mensagem</b><br>${p(question)}</td></tr>
<tr><td style="padding-top:18px;font-size:12px;line-height:1.5;color:#8a879c">${end}</td></tr>
</table></td></tr></table></body></html>`,
    text: `Resposta do suporte\n\n${reply}\n\nSua mensagem:\n${question}\n\n${end}`,
  };
}
