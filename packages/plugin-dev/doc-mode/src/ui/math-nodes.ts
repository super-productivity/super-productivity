/**
 * TipTap `mathBlock` and `mathInline` atom nodes for Doc Mode.
 *
 * Both store raw LaTeX in their `latex` attribute (`data-latex` in HTML,
 * JSON attr in ProseMirror persistence) and render offline via MathJax SVG
 * (`renderLatexToSvg`). Clicking a rendered equation opens an inline/block
 * LaTeX editor; key events inside those inputs stop propagation so typing `/`
 * never triggers the editor's slash menu.
 */

import { InputRule, Node, PasteRule, mergeAttributes } from '@tiptap/core';
import type { NodeViewRendererProps } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { NodeSelection, type EditorState } from '@tiptap/pm/state';
import {
  BLOCK_MATH_INPUT_REGEX,
  BLOCK_MATH_OPEN_INPUT_REGEX,
  BLOCK_MATH_PASTE_REGEX,
  INLINE_MATH_INPUT_REGEX,
  INLINE_MATH_PASTE_REGEX,
  parseInlineMathMatch,
  renderLatexToSvg,
} from '../math-render';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    mathBlock: {
      insertMathBlock: (latex?: string, autoEdit?: boolean) => ReturnType;
    };
  }
}

const EDIT_MATH_EVENT = 'doc-mode:edit-math';

const isInCodeContext = (state: EditorState, from: number, to: number): boolean => {
  const $from = state.doc.resolve(from);
  if ($from.parent.type.spec.code) return true;
  const codeMark = state.schema.marks.code;
  if (!codeMark) return false;
  return (
    state.doc.rangeHasMark(from, to, codeMark) ||
    $from.marks().some((m) => m.type === codeMark)
  );
};

const renderPreviewContent = (
  target: HTMLElement,
  latex: string,
  display: boolean,
  emptyPlaceholder?: string,
): void => {
  const trimmed = latex.trim();
  if (!trimmed) {
    target.classList.remove('is-error');
    if (emptyPlaceholder) {
      target.innerHTML = '';
      const span = document.createElement('span');
      span.className = 'math-block-placeholder';
      span.textContent = emptyPlaceholder;
      target.appendChild(span);
    } else {
      target.textContent = '$…$';
    }
    return;
  }

  const { html, isError } = renderLatexToSvg(trimmed, display);
  target.classList.toggle('is-error', isError);
  if (html) {
    target.innerHTML = html;
  } else {
    target.textContent = trimmed;
  }
};

export const createMathBlockNode = (): Node<{ autoEditNext: boolean }> =>
  Node.create<{ autoEditNext: boolean }>({
    name: 'mathBlock',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,

    addStorage() {
      return {
        autoEditNext: false,
      };
    },

    addAttributes() {
      return {
        latex: {
          default: '',
          parseHTML: (el: HTMLElement) => el.getAttribute('data-latex') ?? '',
          renderHTML: (attrs) => ({ 'data-latex': String(attrs.latex ?? '') }),
        },
      };
    },

    parseHTML() {
      return [{ tag: 'div[data-math-block]' }];
    },

    renderHTML({ HTMLAttributes }) {
      return [
        'div',
        mergeAttributes(HTMLAttributes, {
          'data-math-block': '',
          class: 'math-block',
        }),
      ];
    },

    addCommands() {
      return {
        insertMathBlock:
          (latex = '', autoEdit = false) =>
          ({ commands }) => {
            this.storage.autoEditNext = autoEdit;
            return commands.insertContent({
              type: this.name,
              attrs: { latex },
            });
          },
      };
    },

    addInputRules() {
      const replaceParagraphOrRange = (
        state: EditorState,
        from: number,
        to: number,
        latex: string,
      ): void => {
        const node = this.type.create({ latex });
        const $from = state.doc.resolve(from);
        if ($from.parent.type.name === 'paragraph' && $from.parentOffset === 0) {
          state.tr.replaceRangeWith(
            $from.before($from.depth),
            $from.after($from.depth),
            node,
          );
        } else {
          state.tr.replaceRangeWith(from, to, node);
        }
      };

      return [
        new InputRule({
          find: BLOCK_MATH_INPUT_REGEX,
          handler: ({ state, range, match }) => {
            if (isInCodeContext(state, range.from, range.to)) return null;
            const latex = match[1]?.trim();
            if (!latex) return null;
            replaceParagraphOrRange(state, range.from, range.to, latex);
          },
        }),
        new InputRule({
          find: BLOCK_MATH_OPEN_INPUT_REGEX,
          handler: ({ state, range }) => {
            if (isInCodeContext(state, range.from, range.to)) return null;
            this.storage.autoEditNext = true;
            replaceParagraphOrRange(state, range.from, range.to, '');
          },
        }),
      ];
    },

    addPasteRules() {
      return [
        new PasteRule({
          find: BLOCK_MATH_PASTE_REGEX,
          handler: ({ state, range, match }) => {
            if (isInCodeContext(state, range.from, range.to)) return null;
            const latex = match[1]?.trim();
            if (!latex) return null;
            const node = this.type.create({ latex });
            const $from = state.doc.resolve(range.from);
            const $to = state.doc.resolve(range.to);
            if (
              $from.parent.type.name === 'paragraph' &&
              $from.sameParent($to) &&
              range.from === $from.start() &&
              range.to === $from.end()
            ) {
              state.tr.replaceRangeWith(
                $from.before($from.depth),
                $from.after($from.depth),
                node,
              );
            } else {
              state.tr.replaceRangeWith(range.from, range.to, node);
            }
          },
        }),
      ];
    },

    addKeyboardShortcuts() {
      return {
        Enter: ({ editor }) => {
          const { selection } = editor.state;
          if (
            selection instanceof NodeSelection &&
            selection.node.type.name === this.name
          ) {
            const dom = editor.view.nodeDOM(selection.from);
            if (dom instanceof HTMLElement) {
              dom.dispatchEvent(new CustomEvent(EDIT_MATH_EVENT));
              return true;
            }
            return false;
          }

          if (!selection.empty) return false;
          const { $from } = selection;
          if (
            $from.parent.type.name === 'paragraph' &&
            !$from.parent.type.spec.code &&
            $from.parent.textContent === '$$' &&
            $from.parentOffset === $from.parent.content.size
          ) {
            this.storage.autoEditNext = true;
            const blockFrom = $from.before($from.depth);
            const blockTo = $from.after($from.depth);
            const node = this.type.create({ latex: '' });
            editor.view.dispatch(
              editor.state.tr.replaceRangeWith(blockFrom, blockTo, node),
            );
            return true;
          }
          return false;
        },
      };
    },

    addNodeView() {
      return ({ node, editor, getPos }: NodeViewRendererProps) => {
        let currentLatex = String(node.attrs.latex ?? '');
        let isEditing = false;

        const dom = document.createElement('div');
        dom.className = 'math-block';
        dom.dataset.mathBlock = '';
        dom.dataset.latex = currentLatex;

        const editorWrap = document.createElement('div');
        editorWrap.className = 'math-block-editor';

        const textarea = document.createElement('textarea');
        textarea.className = 'math-block-input';
        textarea.rows = 2;
        textarea.placeholder = 'Enter LaTeX equation (e.g. \\frac{a}{b})…';
        textarea.setAttribute('aria-label', 'LaTeX equation');

        const hint = document.createElement('div');
        hint.className = 'math-block-hint';
        hint.textContent = 'Ctrl/⌘+Enter or Esc to finish';

        editorWrap.appendChild(textarea);
        editorWrap.appendChild(hint);

        const preview = document.createElement('div');
        preview.className = 'math-block-preview';
        preview.setAttribute('role', 'button');
        preview.setAttribute('tabindex', '0');
        preview.title = 'Click to edit equation';
        preview.setAttribute('aria-label', 'Edit equation');

        dom.appendChild(editorWrap);
        dom.appendChild(preview);

        const autoSize = (): void => {
          textarea.style.height = 'auto';
          textarea.style.height = `${Math.max(48, textarea.scrollHeight)}px`;
        };

        const updatePreview = (latex: string): void => {
          renderPreviewContent(preview, latex, true, 'Add a LaTeX equation…');
        };

        const enterEdit = (): void => {
          if (isEditing) return;
          isEditing = true;
          dom.classList.add('is-editing');
          textarea.value = currentLatex;
          autoSize();
          requestAnimationFrame(() => {
            textarea.focus();
            textarea.select();
            autoSize();
          });
        };

        const commitAndExit = (
          moveFocusAfter: boolean,
          insertParagraphIfEnd: boolean,
        ): void => {
          if (!isEditing) return;
          isEditing = false;
          dom.classList.remove('is-editing');
          const nextLatex = textarea.value;
          const pos = getPos();
          if (typeof pos === 'number') {
            const curNode = editor.state.doc.nodeAt(pos);
            if (curNode && curNode.type.name === 'mathBlock') {
              if (nextLatex !== currentLatex) {
                currentLatex = nextLatex;
                dom.dataset.latex = nextLatex;
                editor.view.dispatch(
                  editor.state.tr.setNodeMarkup(pos, undefined, {
                    ...curNode.attrs,
                    latex: nextLatex,
                  }),
                );
              }
              if (moveFocusAfter) {
                const freshNode = editor.state.doc.nodeAt(pos);
                const afterPos = pos + (freshNode?.nodeSize ?? curNode.nodeSize);
                if (afterPos >= editor.state.doc.content.size) {
                  if (insertParagraphIfEnd) {
                    editor
                      .chain()
                      .focus()
                      .insertContentAt(afterPos, { type: 'paragraph' })
                      .setTextSelection(afterPos + 1)
                      .run();
                  } else {
                    editor.chain().focus().setNodeSelection(pos).run();
                  }
                } else {
                  editor
                    .chain()
                    .focus()
                    .setTextSelection(afterPos + 1)
                    .run();
                }
              }
            }
          }
          updatePreview(currentLatex);
        };

        preview.addEventListener('click', (ev) => {
          ev.stopPropagation();
          enterEdit();
        });
        preview.addEventListener('keydown', (ev) => {
          if (ev.key !== 'Enter' && ev.key !== ' ') return;
          ev.preventDefault();
          ev.stopPropagation();
          enterEdit();
        });
        dom.addEventListener(EDIT_MATH_EVENT, () => {
          enterEdit();
        });

        textarea.addEventListener('input', () => {
          autoSize();
          updatePreview(textarea.value);
        });

        textarea.addEventListener('keydown', (ev) => {
          // Never let `/` or formatting shortcuts bubble to editor.view.dom.
          ev.stopPropagation();
          if (ev.key === 'Escape') {
            ev.preventDefault();
            commitAndExit(true, false);
            return;
          }
          if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
            ev.preventDefault();
            commitAndExit(true, true);
          }
        });

        textarea.addEventListener('blur', () => {
          commitAndExit(false, false);
        });

        updatePreview(currentLatex);

        if (this.storage.autoEditNext) {
          this.storage.autoEditNext = false;
          enterEdit();
        }

        return {
          dom,
          update: (updatedNode: ProseMirrorNode): boolean => {
            if (updatedNode.type.name !== 'mathBlock') return false;
            const nextLatex = String(updatedNode.attrs.latex ?? '');
            if (nextLatex !== currentLatex) {
              currentLatex = nextLatex;
              dom.dataset.latex = nextLatex;
              if (isEditing) {
                textarea.value = currentLatex;
                autoSize();
              }
              updatePreview(currentLatex);
            }
            return true;
          },
          stopEvent: (ev: Event): boolean => {
            if (isEditing) return true;
            const target = ev.target;
            return target instanceof globalThis.Node && editorWrap.contains(target);
          },
          ignoreMutation: () => true,
        };
      };
    },
  });

export const createMathInlineNode = (): Node =>
  Node.create({
    name: 'mathInline',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,

    addAttributes() {
      return {
        latex: {
          default: '',
          parseHTML: (el: HTMLElement) => el.getAttribute('data-latex') ?? '',
          renderHTML: (attrs) => ({ 'data-latex': String(attrs.latex ?? '') }),
        },
      };
    },

    parseHTML() {
      return [{ tag: 'span[data-math-inline]' }];
    },

    renderHTML({ HTMLAttributes }) {
      return [
        'span',
        mergeAttributes(HTMLAttributes, {
          'data-math-inline': '',
          class: 'math-inline',
        }),
      ];
    },

    addInputRules() {
      return [
        new InputRule({
          find: INLINE_MATH_INPUT_REGEX,
          handler: ({ state, range, match }) => {
            if (isInCodeContext(state, range.from, range.to)) return null;
            const parsed = parseInlineMathMatch(match);
            if (!parsed) return null;
            const from = range.from + parsed.prefixLen;
            const node = this.type.create({ latex: parsed.latex });
            state.tr.replaceWith(from, range.to, node);
          },
        }),
      ];
    },

    addPasteRules() {
      return [
        new PasteRule({
          find: INLINE_MATH_PASTE_REGEX,
          handler: ({ state, range, match }) => {
            if (isInCodeContext(state, range.from, range.to)) return null;
            const parsed = parseInlineMathMatch(match);
            if (!parsed) return null;
            const from = range.from + parsed.prefixLen;
            const node = this.type.create({ latex: parsed.latex });
            state.tr.replaceWith(from, range.to, node);
          },
        }),
      ];
    },

    addNodeView() {
      return ({ node, editor, getPos }: NodeViewRendererProps) => {
        let currentLatex = String(node.attrs.latex ?? '');
        let isEditing = false;

        const dom = document.createElement('span');
        dom.className = 'math-inline';
        dom.dataset.mathInline = '';
        dom.dataset.latex = currentLatex;

        const preview = document.createElement('span');
        preview.className = 'math-inline-preview';
        preview.title = 'Click to edit equation';

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'math-inline-input';
        input.setAttribute('aria-label', 'Inline LaTeX equation');

        dom.appendChild(preview);
        dom.appendChild(input);

        const updatePreview = (latex: string): void => {
          renderPreviewContent(preview, latex, false);
        };

        const syncInputWidth = (): void => {
          input.style.width = `${Math.max(4, input.value.length + 1)}ch`;
        };

        const enterEdit = (): void => {
          if (isEditing) return;
          isEditing = true;
          dom.classList.add('is-editing');
          input.value = currentLatex;
          syncInputWidth();
          requestAnimationFrame(() => {
            input.focus();
            input.select();
          });
        };

        const commitAndExit = (moveFocusAfter: boolean): void => {
          if (!isEditing) return;
          isEditing = false;
          dom.classList.remove('is-editing');
          const trimmed = input.value.trim();
          const pos = getPos();
          if (typeof pos === 'number') {
            const curNode = editor.state.doc.nodeAt(pos);
            if (curNode && curNode.type.name === 'mathInline') {
              if (!trimmed) {
                editor.view.dispatch(editor.state.tr.delete(pos, pos + curNode.nodeSize));
                if (moveFocusAfter) {
                  editor.chain().focus().setTextSelection(pos).run();
                }
                return;
              }
              if (trimmed !== currentLatex) {
                currentLatex = trimmed;
                dom.dataset.latex = trimmed;
                editor.view.dispatch(
                  editor.state.tr.setNodeMarkup(pos, undefined, {
                    ...curNode.attrs,
                    latex: trimmed,
                  }),
                );
              }
              if (moveFocusAfter) {
                const freshNode = editor.state.doc.nodeAt(pos);
                const afterPos = pos + (freshNode?.nodeSize ?? curNode.nodeSize);
                editor.chain().focus().setTextSelection(afterPos).run();
              }
            }
          }
          updatePreview(currentLatex);
        };

        preview.addEventListener('click', (ev) => {
          ev.stopPropagation();
          enterEdit();
        });

        input.addEventListener('input', syncInputWidth);

        input.addEventListener('keydown', (ev) => {
          // Never let `/` or formatting shortcuts bubble to editor.view.dom.
          ev.stopPropagation();
          if (ev.key === 'Enter' || ev.key === 'Escape') {
            ev.preventDefault();
            commitAndExit(true);
          }
        });

        input.addEventListener('blur', () => {
          commitAndExit(false);
        });

        updatePreview(currentLatex);

        return {
          dom,
          update: (updatedNode: ProseMirrorNode): boolean => {
            if (updatedNode.type.name !== 'mathInline') return false;
            const nextLatex = String(updatedNode.attrs.latex ?? '');
            if (nextLatex !== currentLatex) {
              currentLatex = nextLatex;
              dom.dataset.latex = nextLatex;
              if (isEditing) {
                input.value = currentLatex;
                syncInputWidth();
              }
              updatePreview(currentLatex);
            }
            return true;
          },
          stopEvent: (ev: Event): boolean => {
            if (isEditing) return true;
            const target = ev.target;
            return target instanceof globalThis.Node && input.contains(target);
          },
          ignoreMutation: () => true,
        };
      };
    },
  });
