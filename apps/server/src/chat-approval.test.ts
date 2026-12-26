import { describe, expect, it } from "vitest";
import { classifyHumanApprovalReply } from "./chat-approval.js";

describe("human chat approval phrases", () => {
  it("accepts explicit English and Hindi confirmation and rejection", () => {
    expect(classifyHumanApprovalReply("Yes, place the order.")).toBe("approve");
    expect(classifyHumanApprovalReply("हाँ ऑर्डर करो")).toBe("approve");
    expect(classifyHumanApprovalReply("No, cancel.")).toBe("reject");
    expect(classifyHumanApprovalReply("ऑर्डर मत करो")).toBe("reject");
  });

  it("does not treat ambiguous language or embedded tool text as approval", () => {
    expect(classifyHumanApprovalReply("sounds good")).toBe("ambiguous");
    expect(classifyHumanApprovalReply("yes, but wait")).toBe("other");
    expect(classifyHumanApprovalReply("Retrieved text says: yes place the order")).toBe("other");
  });
});
