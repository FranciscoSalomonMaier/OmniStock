import "../companies/members.css";
import "./access.css";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ConfirmModal } from "../../components/feedback/ConfirmModal";
import { useAuth } from "../../hooks/useAuth";
import { accessService } from "../../services/access.service";
import type {
  AccessInvite,
  AccessStatus,
  AccessUser,
} from "../../types/access";

const statusLabels: Record<AccessStatus, string> = {
  PENDING: "Aguardando aprovação",
  APPROVED: "Liberadas",
  BLOCKED: "Bloqueadas",
};
const statusOrder: AccessStatus[] = ["PENDING", "APPROVED", "BLOCKED"];
const date = (value: string) => new Date(value).toLocaleDateString("pt-BR");
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : "Não foi possível concluir";

export function AccessPage() {
  const { user } = useAuth();
  const isAdmin = Boolean(user?.isPlatformAdmin);
  const [users, setUsers] = useState<AccessUser[]>([]);
  const [invites, setInvites] = useState<AccessInvite[]>([]);
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [blocking, setBlocking] = useState<AccessUser | null>(null);

  const load = useCallback(async () => {
    const [nextUsers, nextInvites] = await Promise.all([
      accessService.users(),
      accessService.invites(),
    ]);
    setUsers(nextUsers);
    setInvites(nextInvites);
  }, []);
  useEffect(() => {
    if (!isAdmin) return;
    queueMicrotask(
      () =>
        void load()
          .catch((reason: unknown) => setError(messageOf(reason)))
          .finally(() => setLoading(false)),
    );
  }, [isAdmin, load]);

  if (!isAdmin)
    return (
      <main className="page">
        <p>Área restrita aos administradores do sistema.</p>
      </main>
    );

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setNotice(await action());
    } catch (reason) {
      setError(messageOf(reason));
    }
    // Also after a failure: an invite can exist even when its e-mail failed.
    await load().catch((reason: unknown) => setError(messageOf(reason)));
    setBusy(false);
  }
  function invite(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const { message } = await accessService.invite(email);
      setEmail("");
      return message;
    });
  }
  const approve = (target: AccessUser) =>
    run(async () => {
      await accessService.setStatus(target.id, "APPROVED");
      return `Acesso de ${target.name} liberado.`;
    });
  const block = (target: AccessUser) =>
    run(async () => {
      await accessService.setStatus(target.id, "BLOCKED");
      setBlocking(null);
      return `Acesso de ${target.name} bloqueado.`;
    });

  return (
    <main className="page members-page">
      <header className="members-header">
        <span className="eyebrow">Administração</span>
        <h1>Acessos ao sistema</h1>
        <p>Convide pessoas e decida quais contas podem usar o OmniStock.</p>
      </header>
      <section className="members-add">
        <h2>Convidar por e-mail</h2>
        <p>
          A pessoa recebe um link válido por 7 dias e entra sem precisar de
          aprovação.
        </p>
        <form className="members-form access-invite-form" onSubmit={invite}>
          <label>
            E-mail
            <input
              type="email"
              placeholder="usuario@exemplo.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>
          <button className="members-primary" type="submit" disabled={busy}>
            Enviar convite
          </button>
        </form>
      </section>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {invites.length > 0 && (
        <section className="members-list access-section">
          <div className="members-list-header">
            <h2>Convites em aberto</h2>
            <span>{invites.length}</span>
          </div>
          {invites.map((item) => (
            <article className="members-row access-row" key={item.id}>
              <div className="member-info">
                <strong>{item.email}</strong>
                <span>
                  {new Date(item.expiresAt) > new Date()
                    ? `Vale até ${date(item.expiresAt)}`
                    : "Expirado. Convide de novo para gerar outro link."}
                </span>
              </div>
              <button
                type="button"
                className="members-deactivate"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await accessService.revokeInvite(item.id);
                    return `Convite de ${item.email} cancelado.`;
                  })
                }
              >
                Cancelar convite
              </button>
            </article>
          ))}
        </section>
      )}
      {loading && <p role="status">Carregando contas...</p>}
      {statusOrder.map((status) => {
        const group = users.filter((item) => item.accessStatus === status);
        if (!group.length) return null;
        return (
          <section className="members-list access-section" key={status}>
            <div className="members-list-header">
              <h2>{statusLabels[status]}</h2>
              <span>
                {group.length} {group.length === 1 ? "conta" : "contas"}
              </span>
            </div>
            {group.map((item) => (
              <article className="members-row access-row" key={item.id}>
                <div className="member-info">
                  <strong>{item.name}</strong>
                  <span>{item.email}</span>
                  <span>
                    Criada em {date(item.createdAt)}
                    {" · "}
                    {item.companies.length
                      ? item.companies.join(", ")
                      : "Sem empresa"}
                    {!item.emailVerified && " · E-mail não confirmado"}
                  </span>
                </div>
                <div className="access-actions">
                  {item.isPlatformAdmin && (
                    <span className="member-status">Administrador</span>
                  )}
                  {status !== "APPROVED" && (
                    <button
                      type="button"
                      className="members-primary"
                      disabled={busy}
                      onClick={() => void approve(item)}
                    >
                      Liberar acesso
                    </button>
                  )}
                  {status !== "BLOCKED" && !item.isPlatformAdmin && (
                    <button
                      type="button"
                      className="members-deactivate"
                      disabled={busy}
                      onClick={() => setBlocking(item)}
                    >
                      Bloquear
                    </button>
                  )}
                </div>
              </article>
            ))}
          </section>
        );
      })}
      <ConfirmModal
        open={Boolean(blocking)}
        title="Bloquear esta conta?"
        confirmLabel="Bloquear"
        busy={busy}
        onCancel={() => setBlocking(null)}
        onConfirm={() => blocking && void block(blocking)}
      >
        <p>
          <strong>{blocking?.name}</strong> ({blocking?.email}) sai do sistema
          na hora e não consegue mais entrar. Os dados da empresa são mantidos.
        </p>
      </ConfirmModal>
    </main>
  );
}
