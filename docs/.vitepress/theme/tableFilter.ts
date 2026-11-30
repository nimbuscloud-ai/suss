/**
 * A search box that narrows every table on the page to the rows whose
 * text contains what was typed, ignoring case, and hides a section once
 * its table has no row left. Without JavaScript every row shows, and the
 * site's own search still finds each row by name.
 */

import { defineComponent, h, ref, useId } from "vue";

/** Show or hide one element, whatever display the theme gives it. */
function setShown(element: HTMLElement, shown: boolean): void {
  element.style.display = shown ? "" : "none";
}

export const TableFilter = defineComponent({
  name: "TableFilter",
  props: {
    label: { type: String, required: true },
  },
  setup(props) {
    const id = useId();
    const summary = ref("");

    function narrow(event: Event): void {
      const query = (event.target as HTMLInputElement).value
        .trim()
        .toLowerCase();
      let matched = 0;
      let total = 0;
      for (const table of document.querySelectorAll<HTMLTableElement>(
        ".vp-doc table",
      )) {
        let shownInTable = 0;
        for (const row of table.tBodies[0]?.rows ?? []) {
          const shown =
            query === "" ||
            (row.textContent ?? "").toLowerCase().includes(query);
          setShown(row, shown);
          shownInTable += shown ? 1 : 0;
          total += 1;
        }

        matched += shownInTable;
        setShown(table, shownInTable > 0);
        const heading = table.previousElementSibling;
        if (heading instanceof HTMLElement && heading.tagName === "H2") {
          setShown(heading, shownInTable > 0);
        }
      }

      summary.value =
        query === "" ? "" : `${matched} of ${total} rows match "${query}".`;
    }

    return () =>
      h("div", { class: "table-filter" }, [
        h("label", { for: id }, props.label),
        h("input", {
          id,
          type: "search",
          autocomplete: "off",
          spellcheck: false,
          onInput: narrow,
        }),
        h("p", { "aria-live": "polite" }, summary.value),
      ]);
  },
});
