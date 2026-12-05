/** @vitest-environment jsdom */
import React from "react";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ useAuth: () => ({ login: vi.fn(), isLoading: false }) }));
vi.mock("@/components/GitHubVersionLink", () => ({ GitHubVersionLink: () => null }));

import LoginPage from "@/pages/auth/login";

describe("LoginPage", () => {
  it("points a user who forgot their password to the reset steps", () => {
    render(<LoginPage />);
    const link = screen.getByRole("link", { name: "Forgot your password?" });
    expect(link).toHaveAttribute("href", expect.stringContaining("#forgot-your-password"));
  });
});
