import { escapeHtml } from './verify-email.template';

function layout(lines: string[], button: string, url: string) {
  const safeUrl = escapeHtml(url);
  return {
    text: `${lines.join(' ')} ${button}: ${url}`,
    html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#172019"><h1>OmniStock</h1>${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}<p><a href="${safeUrl}" style="display:inline-block;padding:12px 20px;background:#237447;color:#fff;text-decoration:none;border-radius:8px">${escapeHtml(button)}</a></p><p>Se o botão não funcionar, copie este link:</p><p style="word-break:break-all">${safeUrl}</p></div>`,
  };
}

export const inviteTemplate = (url: string, days: number) => ({
  subject: 'Convite para usar o OmniStock',
  ...layout(
    [
      'Você foi convidado para usar o OmniStock.',
      `O convite vale por ${days} dias e só funciona para este e-mail. Se você não esperava este convite, ignore esta mensagem.`,
    ],
    'Criar minha conta',
    url,
  ),
});

export const accessApprovedTemplate = (name: string, url: string) => ({
  subject: 'Seu acesso ao OmniStock foi liberado',
  ...layout(
    [`Olá, ${name}.`, 'Seu acesso foi liberado. Você já pode entrar.'],
    'Entrar no OmniStock',
    url,
  ),
});

export const accessRequestTemplate = (
  name: string,
  email: string,
  url: string,
) => ({
  subject: 'Nova conta aguardando aprovação no OmniStock',
  ...layout(
    [
      `${name} (${email}) criou uma conta e confirmou o e-mail.`,
      'A pessoa só consegue entrar depois que você liberar o acesso.',
    ],
    'Ver contas pendentes',
    url,
  ),
});
