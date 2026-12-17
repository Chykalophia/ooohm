import net from "node:net";

/** One message the app sent. */
export interface Mail {
  to: string;
  subject: string;
  /** The decoded text of the message (headers excluded). */
  body: string;
}

/**
 * A tiny SMTP server that keeps what it receives, so a journey can read the sign-in and
 * approval links the app emails (the role Mailpit plays in development). Plain SMTP, no
 * TLS or auth: only the e2e server's `SMTP_*` settings point here.
 */
export interface SmtpSink {
  port: number;
  mails: Mail[];
  /** Waits for a message to `to` (matching `subject` when given) that arrived after `since`. */
  waitFor(to: string, options?: { subject?: RegExp; since?: number; timeoutMs?: number }): Promise<Mail>;
  close(): Promise<void>;
}

function decodeQuotedPrintable(text: string): string {
  return text.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function parseMessage(raw: string, to: string): Mail {
  const split = raw.indexOf("\r\n\r\n");
  const head = raw.slice(0, split).replace(/\r\n[ \t]+/g, " ");
  const body = raw.slice(split + 4);
  const subject = /^Subject:\s*(.*)$/im.exec(head)?.[1] ?? "";
  const encoded = /quoted-printable/i.test(raw);
  return { to, subject, body: encoded ? decodeQuotedPrintable(body) : body };
}

export async function startSmtpSink(port: number): Promise<SmtpSink> {
  const mails: Mail[] = [];
  const times: number[] = [];
  const server = net.createServer((socket) => {
    let to = "";
    let data: string | null = null;
    let buffer = "";
    socket.write("220 sink ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        if (data !== null) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end < 0) return;
          data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          mails.push(parseMessage(data.replace(/^\.\./gm, "."), to));
          times.push(Date.now());
          data = null;
          socket.write("250 OK\r\n");
          continue;
        }
        const eol = buffer.indexOf("\r\n");
        if (eol < 0) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === "EHLO" || verb === "HELO") socket.write("250 sink\r\n");
        else if (verb === "MAIL") socket.write("250 OK\r\n");
        else if (verb === "RCPT") {
          to = /<([^>]*)>/.exec(line)?.[1]?.toLowerCase() ?? "";
          socket.write("250 OK\r\n");
        } else if (verb === "DATA") {
          data = "";
          socket.write("354 go\r\n");
        } else if (verb === "QUIT") {
          socket.write("221 bye\r\n");
          socket.end();
        } else socket.write("250 OK\r\n");
      }
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    port,
    mails,
    async waitFor(to, options = {}) {
      const deadline = Date.now() + (options.timeoutMs ?? 15_000);
      for (;;) {
        const i = mails.findIndex((m, n) => m.to === to.toLowerCase() && (times[n] ?? 0) >= (options.since ?? 0) && (!options.subject || options.subject.test(m.subject)));
        if (i >= 0) return mails[i]!;
        if (Date.now() > deadline) throw new Error(`No email to ${to}${options.subject ? ` matching ${options.subject}` : ""} arrived. Got: ${mails.map((m) => `${m.to}: ${m.subject}`).join(" | ") || "none"}`);
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
