import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import App from "../src/App";

describe("App role-oriented views", () => {
  it("renders the main console heading", () => {
    render(<App />);
    expect(screen.getByText("Role-Oriented R&D Copilot Console")).toBeInTheDocument();
  });

  it("switches to product owner and exposes ops view", () => {
    render(<App />);

    expect(screen.queryByRole("button", { name: "运维观测" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "product_owner" } });
    expect(screen.getByRole("button", { name: "运维观测" })).toBeInTheDocument();
  });
});
