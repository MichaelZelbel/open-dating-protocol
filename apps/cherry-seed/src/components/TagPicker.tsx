import { useId, useRef, useState } from "react";
import { withOwnInterest, withTag, type Added, type PublicTags } from "@/components/own-words";
import {
  POPULAR_TAGS,
  CUSTOM_TAG_MAX_LENGTH,
  TAG_CATEGORIES,
  TAG_LIMITS,
  TAGS,
  tagById,
  tagCount,
  type Tag,
  type TagSelection,
} from "@/protocol/tags";

type TagBucket = (typeof TAG_CATEGORIES)[number]["bucket"];
type Category = (typeof TAG_CATEGORIES)[number];

const ownWordKey = (value: string) => value.trim().toLowerCase();
const maxSearchResults = 20;
const publicCategories = TAG_CATEGORIES.filter((category) => !category.intimate);
const popular = POPULAR_TAGS.map(tagById).filter((tag): tag is Tag => tag !== undefined);

function TagChoices({
  choices,
  selected,
  onToggle,
  label,
}: {
  choices: readonly Tag[];
  selected: readonly string[];
  onToggle: (tag: Tag) => void;
  label: string;
}) {
  return (
    <div className="pl-chips" role="group" aria-label={label}>
      {choices.map((tag) => (
        <button
          type="button"
          className="pl-chip"
          key={tag.id}
          aria-pressed={selected.includes(tag.id)}
          onClick={() => onToggle(tag)}
        >
          {tag.label}
        </button>
      ))}
    </div>
  );
}

function counter(selection: TagSelection, bucket: TagBucket) {
  const cap = TAG_LIMITS[bucket];
  return cap == null ? undefined : `${tagCount(selection, bucket)} of ${cap}`;
}

function categoryText(category: Category, selection: TagSelection) {
  if (category.bucket === "interests" || TAG_LIMITS[category.bucket] == null) return category.label;
  return `${category.label} (${counter(selection, category.bucket)})`;
}

function removeLabel(label: string) {
  return (
    <>
      {label} <span aria-hidden="true">×</span>
    </>
  );
}

export function TagPicker({
  value,
  onChange,
  privateTagsAvailable,
  word: givenWord,
  onWord,
  wordId,
}: {
  value: PublicTags;
  onChange: (value: PublicTags) => void;
  privateTagsAvailable: boolean;
  /** the text in "Your own words", for a form that saves it even when "Add" was not pressed */
  word?: string;
  onWord?: (word: string) => void;
  /** the id of that field, so that the form can move the focus there */
  wordId?: string;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [ownWord, setOwnWord] = useState("");
  const word = givenWord ?? ownWord;
  const setWord = onWord ?? setOwnWord;
  const wordField = wordId ?? `${id}-own`;
  const [showPopular, setShowPopular] = useState(false);
  const [notice, setNotice] = useState("");
  const [wordNotice, setWordNotice] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const selection: TagSelection = { ...value, intimate_tags: [] };
  const search = ownWordKey(query);
  const results = search
    ? TAGS.filter((tag) => !tag.intimate && ownWordKey(tag.label).includes(search))
    : [];

  function take(added: Added<PublicTags>, report: (notice: string) => void) {
    if (added.ok) onChange(added.value);
    report(added.ok ? "" : added.notice);
    return added.ok;
  }

  function toggle(tag: Tag) {
    if (value.tags.includes(tag.id)) {
      onChange({ ...value, tags: value.tags.filter((id) => id !== tag.id) });
      setNotice("");
    } else {
      take(withTag(value, tag), setNotice);
    }
  }

  function focusAfterRemoval(button: HTMLButtonElement) {
    if (document.activeElement !== button) return;
    const neighbor = button.nextElementSibling ?? button.previousElementSibling;
    if (neighbor instanceof HTMLButtonElement) neighbor.focus();
    else searchInput.current?.focus();
  }

  function addWord() {
    if (!word.trim()) return;
    if (take(withOwnInterest(value, word, privateTagsAvailable), setWordNotice)) setWord("");
  }

  return (
    <div className="pl-interest-picker">
      <div className="pl-interest-selected">
        <p className="pl-interest-row">
          <strong>Selected</strong>
          <span className="pl-meta" aria-live="polite">
            {counter(selection, "interests")} interests
          </span>
        </p>
        {value.tags.length || value.interests.length ? (
          <div className="pl-chips" role="group" aria-label="Remove selected tags">
            {value.tags.map((id) => {
              const tag = tagById(id);
              return tag && !tag.intimate ? (
                <button
                  type="button"
                  key={id}
                  className="pl-chip pl-interest-remove"
                  aria-label={`Remove ${tag.label}`}
                  onClick={(event) => {
                    focusAfterRemoval(event.currentTarget);
                    toggle(tag);
                  }}
                >
                  {removeLabel(tag.label)}
                </button>
              ) : null;
            })}
            {value.interests.map((label) => (
              <button
                type="button"
                key={label}
                className="pl-chip pl-interest-remove"
                aria-label={`Remove ${label}`}
                onClick={(event) => {
                  focusAfterRemoval(event.currentTarget);
                  onChange({
                    ...value,
                    interests: value.interests.filter((interest) => interest !== label),
                  });
                  setNotice("");
                }}
              >
                {removeLabel(label)}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="pl-interest-field">
        <label htmlFor={`${id}-search`}>Search tags</label>
        <input
          id={`${id}-search`}
          ref={searchInput}
          type="search"
          value={query}
          maxLength={CUSTOM_TAG_MAX_LENGTH}
          placeholder="Try hiking or jazz"
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            setNotice("");
          }}
        />
      </div>
      {notice ? (
        <p className="pl-interest-notice" role="status">
          {notice}
        </p>
      ) : null}
      {search ? (
        <div className="pl-interest-choices">
          {results.length ? (
            <TagChoices
              choices={results.slice(0, maxSearchResults)}
              selected={value.tags}
              onToggle={toggle}
              label="Search results"
            />
          ) : (
            <p className="pl-meta" role="status">
              No tags match. Add your own words below.
            </p>
          )}
          {results.length > maxSearchResults ? (
            <p className="pl-meta" role="status">
              Try a longer search to narrow these results.
            </p>
          ) : null}
        </div>
      ) : (
        <>
          <div className="pl-interest-choices">
            <p className="pl-interest-row">
              <strong>Popular</strong>
            </p>
            <TagChoices
              choices={showPopular ? popular : popular.slice(0, 8)}
              selected={value.tags}
              onToggle={toggle}
              label="Popular tags"
            />
            <button
              type="button"
              className="pl-linkbtn pl-interest-more"
              aria-expanded={showPopular}
              onClick={() => setShowPopular((before) => !before)}
            >
              {showPopular ? "Show fewer popular tags" : "See all popular tags"}
            </button>
          </div>
          <details className="pl-details">
            <summary>Browse categories</summary>
            <div className="pl-details-body pl-interest-categories">
              {publicCategories.map((category) => (
                <details className="pl-details" key={category.id} name={`${id}-categories`}>
                  <summary>{categoryText(category, selection)}</summary>
                  <div className="pl-details-body">
                    <TagChoices
                      choices={TAGS.filter((tag) => tag.category === category.id)}
                      selected={value.tags}
                      onToggle={toggle}
                      label={category.label}
                    />
                  </div>
                </details>
              ))}
            </div>
          </details>
        </>
      )}
      <div className="pl-interest-field">
        <label htmlFor={wordField}>Your own words</label>
        <div className="pl-interest-word-entry">
          <div className="pl-add-row">
            <input
              id={wordField}
              value={word}
              maxLength={2 * CUSTOM_TAG_MAX_LENGTH}
              placeholder="Type an interest"
              autoComplete="off"
              aria-describedby={wordNotice ? `${id}-own-notice` : undefined}
              aria-invalid={wordNotice ? true : undefined}
              onChange={(event) => {
                setWord(event.target.value);
                setWordNotice("");
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                addWord();
              }}
            />
            <button
              type="button"
              className="pl-btn pl-btn-ghost"
              disabled={!word.trim()}
              onClick={addWord}
            >
              Add
            </button>
          </div>
          <p id={`${id}-own-notice`} className="pl-interest-notice" role="status">
            {wordNotice}
          </p>
        </div>
      </div>
    </div>
  );
}

export function IntimateTagPicker({
  value,
  onChange,
}: {
  value: string[];
  onChange: (tags: string[]) => void;
}) {
  const [notice, setNotice] = useState("");
  const selection: TagSelection = { tags: [], interests: [], intimate_tags: value };
  return (
    <div className="pl-interest-picker">
      {TAG_CATEGORIES.filter((category) => category.intimate).map((category) => (
        <details className="pl-details" key={category.id}>
          <summary>
            {category.label}
            <span className="pl-meta" aria-live="polite">
              {counter(selection, category.bucket) ??
                `${tagCount(selection, category.bucket)} selected`}
            </span>
          </summary>
          <div className="pl-details-body">
            <TagChoices
              choices={TAGS.filter((tag) => tag.category === category.id)}
              selected={value}
              label={category.label}
              onToggle={(tag) => {
                if (value.includes(tag.id)) {
                  onChange(value.filter((id) => id !== tag.id));
                } else {
                  const cap = TAG_LIMITS[category.bucket];
                  if (cap != null && tagCount(selection, category.bucket) >= cap) {
                    setNotice(`You can choose ${cap} here. Remove one to add another.`);
                    return;
                  }
                  onChange([...value, tag.id]);
                }
                setNotice("");
              }}
            />
          </div>
        </details>
      ))}
      {notice ? (
        <p className="pl-interest-notice" role="status">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
