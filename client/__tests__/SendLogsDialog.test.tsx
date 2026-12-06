/** @vitest-environment jsdom */
import React from "react";
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  toastMock,
  scrubLogLinesMock,
  detectPlatformMock,
  sendLogsMock,
  buildGitHubIssueUrlMock,
  fetchDiagnosticsReportMock,
  findRecentDuplicateMock,
  recordSentReportMock,
  prepareReportMock,
} = vi.hoisted(() => ({
  toastMock: vi.fn(),
  fetchDiagnosticsReportMock: vi.fn(async () => "=== DIAG ==="),
  scrubLogLinesMock: vi.fn((lines: string[]) => lines.join("\n")),
  detectPlatformMock: vi.fn(() => "Windows"),
  sendLogsMock: vi.fn(),
  buildGitHubIssueUrlMock: vi.fn(() => "https://github.com/Doezer/Questarr/issues/new?title=test"),
  findRecentDuplicateMock: vi.fn(
    (): { signature: string; sentAt: number; code?: string } | undefined => undefined
  ),
  recordSentReportMock: vi.fn(),
  prepareReportMock: vi.fn(),
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock }),
}));

vi.mock("@/lib/send-logs", () => ({
  scrubLogLines: scrubLogLinesMock,
  detectPlatform: detectPlatformMock,
  sendLogs: sendLogsMock,
  buildGitHubIssueUrl: buildGitHubIssueUrlMock,
  fetchDiagnosticsReport: fetchDiagnosticsReportMock,
  findRecentDuplicate: findRecentDuplicateMock,
  recordSentReport: recordSentReportMock,
  prepareReport: prepareReportMock,
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    asChild,
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    asChild?: boolean;
    children: React.ReactNode;
  }) => {
    if (asChild && React.isValidElement(children)) {
      return React.cloneElement(children, props);
    }
    return (
      <button type="button" {...props}>
        {children}
      </button>
    );
  },
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div data-testid="dialog-root">{children}</div> : null,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children, ...props }: React.HTMLAttributes<HTMLParagraphElement>) => (
    <p {...props}>{children}</p>
  ),
  DialogFooter: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  ),
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => (
    <h2 {...props}>{children}</h2>
  ),
}));

vi.mock("lucide-react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const icon = (name: string) => () => <span data-testid={name} />;
  return {
    ...actual,
    Copy: icon("icon-copy"),
    ExternalLink: icon("icon-external-link"),
    Loader2: icon("icon-loader"),
    Send: icon("icon-send"),
    ShieldAlert: icon("icon-shield"),
  };
});

import SendLogsDialog from "../src/components/SendLogsDialog";

describe("SendLogsDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findRecentDuplicateMock.mockReturnValue(undefined);
    prepareReportMock.mockImplementation(
      (options: { logLines: string[]; diagnostics: string; note: string }) => {
        const logs = scrubLogLinesMock(options.logLines);
        return {
          logs: options.diagnostics ? `${options.diagnostics}\n\n${logs}` : logs,
          title: "Support log vunknown - test",
          labels: ["trigger:manual"],
          signature: "sig-1",
          duplicateKey: "key-1",
          note: options.note.trim(),
        };
      }
    );
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  it("submits scrubbed logs and shows the success state", async () => {
    sendLogsMock.mockResolvedValue({ ok: true, code: "ABCD", issueNumber: 123 });
    const onOpenChange = vi.fn();
    const privateIp = ["10", "0", "0", "1"].join(".");
    const currentDate = new Date("2026-05-31T12:34:56.000Z");

    const { rerender } = render(
      <SendLogsDialog
        open={true}
        onOpenChange={onOpenChange}
        logLines={["user@example.com", privateIp]}
        getCurrentDate={() => currentDate}
      />
    );

    expect(screen.getByText("Send logs to support")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send logs" }));

    expect(await screen.findByText("Logs uploaded")).toBeInTheDocument();
    expect(scrubLogLinesMock).toHaveBeenCalledWith(["user@example.com", privateIp]);
    expect(sendLogsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        logs: `=== DIAG ===\n\nuser@example.com\n${privateIp}`,
        appVersion: "unknown",
        platform: "Windows",
        timestamp: "2026-05-31T12:34:56.000Z",
      })
    );
    expect(buildGitHubIssueUrlMock).toHaveBeenCalledWith("ABCD", "unknown", 123);
    expect(recordSentReportMock).toHaveBeenCalledWith("key-1", "ABCD", currentDate.getTime());

    fireEvent.click(screen.getByRole("button", { name: "Copy support code" }));
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith("ABCD");
    });
    expect(toastMock).toHaveBeenCalledWith({
      title: "Copied",
      description: "Code ABCD copied to clipboard",
    });

    expect(screen.getByRole("link", { name: "Create GitHub issue" })).toHaveAttribute(
      "href",
      "https://github.com/Doezer/Questarr/issues/new?title=test"
    );

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    rerender(<SendLogsDialog open={false} onOpenChange={onOpenChange} logLines={["x"]} />);
    rerender(<SendLogsDialog open={true} onOpenChange={onOpenChange} logLines={["x"]} />);
    expect(screen.getByText("Send logs to support")).toBeInTheDocument();
  });

  it("sends the optional note with the triage metadata", async () => {
    sendLogsMock.mockResolvedValue({ ok: true, code: "ABCD", issueNumber: 123 });
    render(<SendLogsDialog open={true} onOpenChange={vi.fn()} logLines={["line 1"]} />);

    fireEvent.change(screen.getByLabelText("What were you doing? (optional)"), {
      target: { value: "  searched for a game  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send logs" }));

    expect(await screen.findByText("Logs uploaded")).toBeInTheDocument();
    expect(sendLogsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Support log vunknown - test",
        labels: ["trigger:manual"],
        signature: "sig-1",
        note: "searched for a game",
      })
    );
  });

  it("flags an identical recent report and sends it only after confirmation", async () => {
    findRecentDuplicateMock.mockReturnValue({
      signature: "sig-1",
      sentAt: Date.now(),
      code: "ZZZZ",
    });
    sendLogsMock.mockResolvedValue({ ok: true, code: "ABCD", issueNumber: 123 });
    render(<SendLogsDialog open={true} onOpenChange={vi.fn()} logLines={["line 1"]} />);

    fireEvent.click(screen.getByRole("button", { name: "Send logs" }));

    expect(await screen.findByRole("status")).toHaveTextContent("support code ZZZZ");
    expect(sendLogsMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Send anyway" }));
    expect(await screen.findByText("Logs uploaded")).toBeInTheDocument();
    expect(sendLogsMock).toHaveBeenCalledTimes(1);
  });

  it("shows an error state, rate-limit guidance, and lets the user retry", async () => {
    sendLogsMock.mockResolvedValue({
      ok: false,
      status: 429,
      message: "Rate limit reached (5 submissions per hour). Try again later.",
    });

    render(<SendLogsDialog open={true} onOpenChange={vi.fn()} logLines={["line 1"]} />);

    fireEvent.click(screen.getByRole("button", { name: "Send logs" }));

    expect(await screen.findByText("Upload failed")).toBeInTheDocument();
    expect(screen.getByText(/5 log bundles per hour/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("Send logs to support")).toBeInTheDocument();
  });

  it("shows a destructive toast when copying the support code fails", async () => {
    sendLogsMock.mockResolvedValue({ ok: true, code: "WXYZ", issueNumber: 999 });
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockRejectedValue(new Error("denied")),
      },
    });

    render(<SendLogsDialog open={true} onOpenChange={vi.fn()} logLines={["line 1"]} />);

    fireEvent.click(screen.getByRole("button", { name: "Send logs" }));
    expect(await screen.findByText("Logs uploaded")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copy support code" }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: "Copy failed",
        description: "Clipboard access denied",
        variant: "destructive",
      });
    });
  });

  it("falls back to the legacy copy method when the Clipboard API is unavailable", async () => {
    sendLogsMock.mockResolvedValue({ ok: true, code: "QWER", issueNumber: 321 });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    const execCommandMock = vi.fn().mockReturnValue(true);
    Object.assign(document, { execCommand: execCommandMock });

    render(<SendLogsDialog open={true} onOpenChange={vi.fn()} logLines={["line 1"]} />);

    fireEvent.click(screen.getByRole("button", { name: "Send logs" }));
    expect(await screen.findByText("Logs uploaded")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copy support code" }));

    await waitFor(() => {
      expect(execCommandMock).toHaveBeenCalledWith("copy");
      expect(toastMock).toHaveBeenCalledWith({
        title: "Copied",
        description: "Code QWER copied to clipboard",
      });
    });
  });

  it("shows a fallback toast when neither the Clipboard API nor the legacy copy method are available", async () => {
    sendLogsMock.mockResolvedValue({ ok: true, code: "QWER", issueNumber: 321 });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
    const execCommandMock = vi.fn().mockReturnValue(false);
    Object.assign(document, { execCommand: execCommandMock });

    render(<SendLogsDialog open={true} onOpenChange={vi.fn()} logLines={["line 1"]} />);

    fireEvent.click(screen.getByRole("button", { name: "Send logs" }));
    expect(await screen.findByText("Logs uploaded")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copy support code" }));

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        title: "Copy failed",
        description: "Clipboard access denied",
        variant: "destructive",
      });
    });
  });

  it("disables submission when there are no logs to send and can be cancelled", () => {
    const onOpenChange = vi.fn();
    render(<SendLogsDialog open={true} onOpenChange={onOpenChange} logLines={[]} />);

    expect(screen.getByRole("button", { name: "Send logs" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
