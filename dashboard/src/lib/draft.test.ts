import { describe, expect, it } from "vitest";
import { afterSave, editsLeft, withChanges } from "./draft";

interface Form {
  time: string;
  days: number[];
  on: boolean;
}

describe("editsLeft", () => {
  it("drops what was sent and keeps what was typed while it was on its way", () => {
    const sent: Partial<Form> = { time: "20:00", days: [0, 1] };
    expect(editsLeft<Form>({ time: "20:00", days: [0, 1] }, sent)).toEqual({});
    expect(editsLeft<Form>({ time: "21:00", days: [0, 1] }, sent)).toEqual({ time: "21:00" });
    expect(editsLeft<Form>({ time: "20:00", days: [0, 1], on: true }, sent)).toEqual({ on: true });
    expect(editsLeft<Form>({ days: [0] }, sent)).toEqual({ days: [0] });
  });
});

describe("afterSave", () => {
  const sent: Form = { time: " 20:00", days: [1, 0], on: false };
  const stored: Form = { time: "20:00", days: [0, 1], on: false };

  it("shows what is stored where nothing has changed since", () => {
    expect(afterSave({ ...sent, days: [1, 0] }, sent, stored)).toEqual(stored);
  });

  it("keeps a field changed while the save was on its way", () => {
    expect(afterSave({ ...sent, on: true }, sent, stored)).toEqual({ ...stored, on: true });
    expect(afterSave({ ...sent, days: [2] }, sent, stored)).toEqual({ ...stored, days: [2] });
  });
});

describe("withChanges", () => {
  const base: Form = { time: "20:00", days: [0], on: false };

  it("sends what is stored now, with only what was changed here", () => {
    const elsewhere: Form = { time: "07:00", days: [0, 1], on: false };
    expect(withChanges(elsewhere, base, { ...base, on: true })).toEqual({ ...elsewhere, on: true });
  });

  it("lets this page win the field that both changed, and keeps fields this page does not know", () => {
    const elsewhere = { time: "07:00", days: [0], on: true, extra: 5 } as Form;
    expect(withChanges(elsewhere, base, { ...base, time: "21:00" })).toEqual({ time: "21:00", days: [0], on: true, extra: 5 });
  });
});
