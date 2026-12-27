import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const page = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--paper)",
    color: "var(--type)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--mono)",
    lineHeight: "1.62",
    overscrollBehavior: "contain",
  },
  ".cm-content": { caretColor: "var(--type)" },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--type)",
    borderLeftWidth: "2px",
  },
  ".cm-gutters": {
    backgroundColor: "var(--paper)",
    color: "#766a9c",
    border: "0",
  },
  ".cm-activeLine": { backgroundColor: "#ece5fb80" },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--type)",
  },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
    { backgroundColor: "#ffcf8780" },
  ".cm-selectionMatch": { backgroundColor: "#ffcf8755" },
  "&.cm-focused .cm-matchingBracket": {
    backgroundColor: "#93d3ea99",
    outline: "none",
  },
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--paper-shade)",
    border: "0",
    color: "var(--type)",
    padding: "0 6px",
  },
  ".cm-tooltip": {
    backgroundColor: "#fff",
    color: "var(--type)",
    border: "0",
    boxShadow: "0 14px 34px -12px #1d1238aa",
    fontFamily: "var(--jost)",
  },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--mono)" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "5px 12px" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "#2743d6",
    color: "#fff",
  },
  ".cm-panels": {
    backgroundColor: "var(--paper-shade)",
    color: "var(--type)",
    fontFamily: "var(--jost)",
  },
  ".cm-panels.cm-panels-top": { borderBottom: "0" },
  ".cm-panel.cm-search": { padding: "10px 14px" },
  ".cm-textfield": {
    backgroundColor: "#fff",
    border: "1px solid #8f82b5",
    padding: "6px 8px",
    fontSize: "15px",
  },
  ".cm-button": {
    backgroundImage: "none",
    backgroundColor: "#fff",
    border: "1px solid #8f82b5",
    padding: "6px 10px",
    fontSize: "15px",
  },
  ".cm-lintRange-error": {
    backgroundImage: "none",
    textDecoration: "underline wavy var(--danger)",
    textUnderlineOffset: "4px",
  },
  ".cm-lintRange-warning, .cm-lintRange-info": {
    backgroundImage: "none",
    textDecoration: "underline dotted #8a5a00",
    textUnderlineOffset: "4px",
  },
  ".cm-ySelectionInfo": {
    fontFamily: "var(--jost)",
    fontSize: "13px",
    fontWeight: "500",
    padding: "1px 6px",
    top: "-1.35em",
    opacity: "1",
    color: "#fff",
    transitionDelay: "0s",
  },
});

const ink = HighlightStyle.define([
  { tag: tags.comment, color: "#6b5f90", fontStyle: "italic" },
  {
    tag: [tags.keyword, tags.tagName, tags.function(tags.name)],
    color: "#2743d6",
  },
  { tag: [tags.definitionKeyword, tags.moduleKeyword], color: "#7a1230" },
  { tag: tags.heading, color: "#7a1230" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: [tags.string, tags.labelName, tags.link, tags.url], color: "#0b6047" },
  { tag: [tags.number, tags.atom, tags.literal], color: "#a8330c" },
  { tag: [tags.special(tags.string), tags.operator], color: "#a8330c" },
  { tag: [tags.brace, tags.squareBracket, tags.paren], color: "#6b5f90" },
]);

export const pageTheme = [page, syntaxHighlighting(ink)];
