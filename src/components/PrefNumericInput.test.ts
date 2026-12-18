import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount } from "@vue/test-utils";
import { setActivePinia, createPinia } from "pinia";
import PrefNumericInput from "./PrefNumericInput.vue";
import type { GlobalPreferences } from "../types/boinc";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("./PrefSourcePopover.vue", () => ({
  default: { template: "<div />" },
}));

// max_ncpus_pct: BOINC default = 100, nonzero — good for override/file tests
const FIELD = "max_ncpus_pct" as keyof GlobalPreferences;
// max_bytes_sec_down: BOINC default = 0 — needed for zero-display tests
const FIELD_ZERO_DEFAULT = "max_bytes_sec_down" as keyof GlobalPreferences;

function mountNumeric(
  modelValue: number,
  extra: { zeroLabel?: string; field?: keyof GlobalPreferences } = {},
) {
  const { field = FIELD, ...rest } = extra;
  return mount(PrefNumericInput, {
    props: { modelValue, label: "CPU limit", field, ...rest },
  });
}

describe("PrefNumericInput", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("renders the label", () => {
    const wrapper = mountNumeric(50);
    expect(wrapper.text()).toContain("CPU limit");
  });

  it("shows current value in the input", () => {
    const wrapper = mountNumeric(75);
    const input = wrapper.find("input");
    expect(input.element.value).toBe("75");
  });

  // In PrefNumericInput, modelValue=0 means "no override" — the component falls back
  // to store effective value or BOINC default. For fields with BOINC default=0 (e.g.
  // max_bytes_sec_down), effectiveValue=0 and displayValue is empty string.
  it("shows empty string when value is 0 and BOINC default is also 0", () => {
    const wrapper = mountNumeric(0, { field: FIELD_ZERO_DEFAULT });
    const input = wrapper.find("input");
    expect(input.element.value).toBe("");
  });

  it("shows zeroLabel as placeholder when value is 0 and BOINC default is 0", () => {
    const wrapper = mountNumeric(0, {
      field: FIELD_ZERO_DEFAULT,
      zeroLabel: "Unlimited",
    });
    const input = wrapper.find("input");
    expect(input.element.placeholder).toBe("Unlimited");
  });

  it("emits update:modelValue when input changes", async () => {
    const wrapper = mountNumeric(50);
    await wrapper.find("input").setValue("80");
    const emitted = wrapper.emitted("update:modelValue");
    expect(emitted).toBeTruthy();
    expect(emitted![0][0]).toBe(80);
  });

  describe("fallback behaviour", () => {
    it("shows the BOINC default when modelValue is 0 (no override)", () => {
      // max_ncpus_pct default = 100
      const wrapper = mountNumeric(0);
      expect(
        (wrapper.find("input").element as HTMLInputElement).value,
      ).toBe("100");
    });

    it("prefers a non-zero modelValue over the BOINC default", () => {
      const wrapper = mountNumeric(50);
      expect(
        (wrapper.find("input").element as HTMLInputElement).value,
      ).toBe("50");
    });

    it("emits 0 when the input is cleared", async () => {
      const wrapper = mountNumeric(50);
      await wrapper.find("input").setValue("");
      expect(wrapper.emitted("update:modelValue")![0][0]).toBe(0);
    });

    it("ignores non-numeric input", async () => {
      const wrapper = mountNumeric(50);
      await wrapper.find("input").setValue("abc");
      expect(wrapper.emitted("update:modelValue")).toBeFalsy();
    });
  });
});
