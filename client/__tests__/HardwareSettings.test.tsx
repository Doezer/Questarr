/**
 * @vitest-environment jsdom
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HardwareSettings } from "../src/components/HardwareSettings";

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/queryClient", () => ({
  apiRequest,
  ApiError: class ApiError extends Error {},
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const PROFILE = {
  id: "11111111-1111-4111-8111-111111111111",
  userId: "u",
  name: "Desktop",
  kind: "custom",
  presetKey: null,
  cpuName: null,
  gpuName: "GTX 1060",
  ramMb: 16384,
  vramMb: null,
  diskFreeMb: 102400,
  os: null,
  isDefaultFilter: true,
};

function renderCard(profiles: unknown[]) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        queryFn: async ({ queryKey }) => (queryKey[0] === "/api/hardware-presets" ? [] : profiles),
      },
    },
  });
  render(
    <QueryClientProvider client={client}>
      <HardwareSettings />
    </QueryClientProvider>
  );
}

describe("HardwareSettings", () => {
  beforeEach(() => apiRequest.mockReset().mockResolvedValue(undefined));

  it("shows an empty state, then creates a profile with sizes in megabytes", async () => {
    renderCard([]);
    expect(await screen.findByText("No hardware profile yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Laptop" } });
    fireEvent.change(screen.getByLabelText("Memory (GB)"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(apiRequest).toHaveBeenCalledWith(
      "POST",
      "/api/hardware-profiles",
      expect.objectContaining({ name: "Laptop", kind: "custom", ramMb: 8192, diskFreeMb: null })
    );
  });

  it("lists profiles with a summary and edits one", async () => {
    renderCard([PROFILE]);
    expect(await screen.findByText("GTX 1060 · 16 GB RAM · 100 GB free")).toBeInTheDocument();
    expect(screen.getByText("Library filter")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit profile Desktop" }));
    expect(screen.getByLabelText("Free disk space (GB)")).toHaveValue("100");
    fireEvent.change(screen.getByLabelText("Free disk space (GB)"), { target: { value: "50,5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(apiRequest).toHaveBeenCalledWith(
      "PATCH",
      `/api/hardware-profiles/${PROFILE.id}`,
      expect.objectContaining({ diskFreeMb: 51712 })
    );
  });

  it("refuses a size that is not a number instead of wiping the stored value", async () => {
    renderCard([PROFILE]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit profile Desktop" }));
    fireEvent.change(screen.getByLabelText("Memory (GB)"), { target: { value: "lots" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Memory");
    expect(screen.getByRole("button", { name: "Save profile" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Memory (GB)"), { target: { value: "" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("closes the form when the profile being edited is deleted", async () => {
    renderCard([PROFILE]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit profile Desktop" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete profile Desktop" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete profile" }));
    await waitFor(() => expect(screen.queryByLabelText("Profile name")).not.toBeInTheDocument());
  });

  it("tells a failed load apart from an empty list and offers a retry", async () => {
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          queryFn: async ({ queryKey }) => {
            if (queryKey[0] === "/api/hardware-presets") return [];
            throw new Error("offline");
          },
        },
      },
    });
    render(
      <QueryClientProvider client={client}>
        <HardwareSettings />
      </QueryClientProvider>
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be loaded");
    expect(screen.queryByText("No hardware profile yet.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("keeps the stored size when only the name changes", async () => {
    renderCard([{ ...PROFILE, ramMb: 1537 }]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit profile Desktop" }));
    fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Desk" } });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect(apiRequest).toHaveBeenCalledWith(
      "PATCH",
      `/api/hardware-profiles/${PROFILE.id}`,
      expect.objectContaining({ name: "Desk", ramMb: 1537 })
    );
  });

  it("deletes a profile after confirmation", async () => {
    renderCard([PROFILE]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete profile Desktop" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete profile" }));
    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith("DELETE", `/api/hardware-profiles/${PROFILE.id}`)
    );
  });
});
