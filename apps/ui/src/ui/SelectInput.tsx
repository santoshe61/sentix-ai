import { h } from "preact";
import { useRef, useState } from "preact/hooks";
import { validateAnswer, type OptionsBlock } from "@sentix-ai/protocol";
import { CheckIcon, CloseIcon } from "./icons.js";
import { InlineText } from "./FormattedText.js";
import { CardHint } from "./CardHint.js";

/**
 * The `options` block drawn as a dropdown (`display: "select"`). It always has its own Submit
 * button, so the user can look over the answer before sending it (a list of buttons submits on
 * tap, which is exactly what a dropdown is chosen to avoid). The same component covers every
 * combination of `multiple` and `searchable`:
 *
 * - single, not searchable: a native `<select>`. Native on purpose: it is keyboard and
 *   screen-reader friendly, shows the platform picker on a phone, and needs no extra code.
 * - `searchable` (single or multiple): a combobox. A text box filters the options as the user
 *   types, a list below it shows the matches.
 * - `multiple` (searchable or not): a combobox as well, because a native `<select multiple>` is an
 *   awkward box on a phone. The picked options show as removable pills above it.
 *
 * Submit stays disabled until the answer passes `validateAnswer`, the same check a server runs.
 * An option's `description` has no place inside a dropdown and is not shown.
 */
export interface SelectCardProps {
  /** The block exactly as sent: label, options, `multiple`, `searchable`, `required`,
   *  `defaultValue` and `validations` are all read from it. */
  block: OptionsBlock;
  /** The submitted value(s), once answered (also after a reload of the transcript). */
  answer?: string | string[];
  locked: boolean;
  /** Colour of the Submit button of the combobox variant. */
  primaryColor: string;
  /** `i18n.strings`: `selectPlaceholder` is the empty entry's text, `selectSearch` the search
   *  box's placeholder, `selectNoMatches` the empty-list text. */
  strings?: Record<string, string>;
  /** @param value - One option value, or an array of them for a `multiple` block.
   *  @param displayText - The picked labels, joined with ", ". */
  onSubmit: (value: string | string[], displayText: string) => void;
}

/** Normalises a `defaultValue` (a string or an array) into a list of picked values. */
function toList(value: string | string[] | undefined): string[] {
  if (value === undefined || value === "") return [];
  return Array.isArray(value) ? value : [value];
}

export function SelectCard({ block, answer, locked, primaryColor, strings, onSubmit }: SelectCardProps) {
  const { options, label } = block;
  const multiple = block.multiple === true;
  const searchable = block.searchable === true;

  // What is picked but not yet submitted, starting from the block's own default. Once answered,
  // the authoritative `answer` wins (read on every render, not seeded into state, so an answer
  // that arrives while the card is already mounted is shown without a remount).
  const [pending, setPending] = useState<string[]>(() => toList(block.defaultValue));
  const picked = answer !== undefined ? toList(answer) : pending;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  /** Index (within the filtered list) the keyboard is on. */
  const [active, setActive] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const labelOf = (value: string) => options.find((o) => o.value === value)?.label ?? value;

  // Single picks answer with a string, multiple with an array, exactly as the server expects.
  const answerValue: string | string[] = multiple ? picked : (picked[0] ?? "");
  const issue = validateAnswer(block, answerValue);
  const canSubmit = !locked && issue === null;

  const submit = (event: Event) => {
    event.preventDefault();
    if (!canSubmit) return;
    onSubmit(answerValue, picked.map(labelOf).join(", "));
  };

  // ---- Locked: show what was answered ---------------------------------------------------
  if (locked) {
    return (
      <div class="sentix-card sentix-card-options">
        <div class="sentix-card-label"><InlineText text={label} /></div>
        <div class="sentix-card-answer">
          <span>{picked.map(labelOf).join(", ")}</span>
          <CheckIcon color="oklch(65% 0.15 150)" />
        </div>
      </div>
    );
  }

  // ---- Single, not searchable: the native dropdown --------------------------------------
  if (!multiple && !searchable) {
    return (
      <div class="sentix-card sentix-card-options">
        <div class="sentix-card-label"><InlineText text={label} /></div>
        <CardHint hint={block.hint} />
        <form class="sentix-card-form" onSubmit={submit}>
          <select
            class="sentix-card-select"
            aria-label={label}
            value={picked[0] ?? ""}
            onChange={(e) => setPending(toList((e.target as HTMLSelectElement).value))}
          >
            {/* The empty entry keeps "nothing chosen yet" distinct from the first real option. */}
            <option value="" disabled>
              {strings?.selectPlaceholder ?? "Choose…"}
            </option>
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button type="submit" class="sentix-card-submit" title="Submit" disabled={!canSubmit}>
            <CheckIcon />
          </button>
        </form>
      </div>
    );
  }

  // ---- Combobox (searchable and/or multiple) --------------------------------------------
  const needle = query.trim().toLowerCase();
  const shown = searchable && needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
  const maxPicks = multiple && block.validations?.max !== undefined ? Number(block.validations.max) : undefined;
  const atMax = maxPicks !== undefined && picked.length >= maxPicks;

  /** Picks or un-picks one option. A single pick replaces the choice and closes the list. */
  const choose = (value: string) => {
    if (multiple) {
      setPending((prev) => (prev.includes(value) ? prev.filter((v) => v !== value) : atMax ? prev : [...prev, value]));
      // A multi pick keeps the list open so several can be ticked in a row.
    } else {
      setPending([value]);
      setOpen(false);
      setQuery("");
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(shown.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter" && open && shown[active]) {
      // Enter picks the highlighted option while the list is open; it must not submit the form.
      e.preventDefault();
      choose(shown[active].value);
    } else if (e.key === "Escape") {
      setOpen(false);
    } else if (e.key === "Backspace" && multiple && query === "" && picked.length > 0) {
      // Backspace in an empty box removes the last pill, like every tag input.
      setPending(picked.slice(0, -1));
    }
  };

  // Closes the list when focus leaves the whole control (not just the text box, or a tap on an
  // option would close it before the tap lands).
  const onFocusOut = (e: FocusEvent) => {
    if (!wrapperRef.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
  };

  const listId = `sentix-combo-${label.replace(/\W+/g, "-")}`;

  return (
    <div class="sentix-card sentix-card-options">
      <div class="sentix-card-label">
        <InlineText text={label} />
        {multiple ? " · choose one or more" : ""}
      </div>
      <CardHint hint={block.hint} />
      <form onSubmit={submit}>
        <div class="sentix-combo" ref={wrapperRef} onFocusOut={onFocusOut}>
          <div class="sentix-combo-box">
            {multiple &&
              picked.map((value) => (
                <span class="sentix-pill" key={value}>
                  {labelOf(value)}
                  <button
                    type="button"
                    class="sentix-pill-remove"
                    title={`Remove ${labelOf(value)}`}
                    aria-label={`Remove ${labelOf(value)}`}
                    onClick={() => setPending((prev) => prev.filter((v) => v !== value))}
                  >
                    <CloseIcon size={9} />
                  </button>
                </span>
              ))}
            <input
              class="sentix-combo-input"
              role="combobox"
              aria-label={label}
              aria-expanded={open}
              aria-controls={listId}
              aria-autocomplete={searchable ? "list" : "none"}
              // Not searchable: the box is only a trigger for the list, so typing does nothing.
              readOnly={!searchable}
              // A single pick shows its label in the box while the list is closed.
              value={open || multiple ? query : picked[0] ? labelOf(picked[0]) : ""}
              placeholder={picked.length > 0 && multiple ? "" : (searchable ? strings?.selectSearch : strings?.selectPlaceholder) ?? (searchable ? "Search…" : "Choose…")}
              onFocus={() => setOpen(true)}
              onClick={() => setOpen(true)}
              onInput={(e) => {
                setQuery((e.target as HTMLInputElement).value);
                setActive(0);
                setOpen(true);
              }}
              onKeyDown={onKeyDown}
            />
          </div>
          {open && (
            <ul class="sentix-combo-list" role="listbox" id={listId} aria-multiselectable={multiple}>
              {shown.length === 0 && <li class="sentix-combo-empty">{strings?.selectNoMatches ?? "No matches"}</li>}
              {shown.map((option, index) => {
                const selected = picked.includes(option.value);
                return (
                  <li
                    key={option.value}
                    role="option"
                    aria-selected={selected}
                    class={`sentix-combo-option${selected ? " sentix-combo-option-selected" : ""}${index === active ? " sentix-combo-option-active" : ""}`}
                    // mousedown, not click: it runs before the text box loses focus, so the
                    // list is still open when the tap lands.
                    onMouseDown={(e) => {
                      e.preventDefault();
                      choose(option.value);
                    }}
                  >
                    {option.label}
                    {selected && <CheckIcon size={12} />}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <button type="submit" class="sentix-card-submit-wide" title="Submit" style={{ background: primaryColor }} disabled={!canSubmit}>
          Submit{multiple && picked.length > 0 ? ` (${picked.length})` : ""}
        </button>
      </form>
    </div>
  );
}
