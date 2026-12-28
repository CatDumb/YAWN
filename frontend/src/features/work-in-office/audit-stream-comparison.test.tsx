import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { AuditStreamComparison } from "./audit-stream-comparison";

it("shows both streams without claiming automatic approval", () => {
  render(
    <AuditStreamComparison
      approved={{ days: "1", ratio: "50%", balance: "-1" }}
      approvedLabel="Approved"
      balanceLabel="Balance"
      expectedLabel="2"
      selfSubmitted={{ days: "2", ratio: "100%", balance: "0" }}
      selfSubmittedLabel="Self-submitted"
    />,
  );

  expect(screen.getByText("Approved")).toBeVisible();
  expect(screen.getAllByText("Self-submitted")).toHaveLength(1);
  expect(screen.queryByRole("button")).toBeNull();
});
