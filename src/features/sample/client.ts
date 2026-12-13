import { FunctionsHttpError } from "@supabase/supabase-js";
import { Modal, Offcanvas } from "bootstrap";
import { TabulatorFull as Tabulator } from "tabulator-tables";
import { createSupabaseBrowserClient } from "../../lib/supabase/client.ts";
import type { Database } from "../../types/database.types.ts";
import { createImportFlow } from "./import.ts";
import type { FunctionCallResult, ImportOutcome } from "./import.ts";
import {
  classifySampleUpdateResponse,
  isConfirmedSampleInsertResponse,
  isSampleContentUnchanged,
  isSampleDisplayRow,
  validateSampleContent,
} from "./logic.ts";

// Supabase生成型から、一覧行・追加データ・画面状態に必要な型を作る。
type SampleTableName = "sample";
type SampleTable = Database["public"]["Tables"][SampleTableName];
type SampleInsert = SampleTable["Insert"];
type SampleUpdate = SampleTable["Update"];
type SampleIdField = {
  [Field in keyof SampleTable["Row"]]: SampleTable["Row"][Field] extends number ? Field : never;
}[keyof SampleTable["Row"]];
type RequiredStringInsertField = {
  [Field in keyof SampleInsert]-?: SampleInsert[Field] extends string
    ? Field
    : never;
}[keyof SampleInsert];
type DisplayRow = Record<string, number | string>;
type ListState = "loading" | "success" | "error" | "auth-error";
type LoadOutcome = "success" | "error" | "auth-error" | "stale";
type PanelMode = "idle" | "create" | "edit";

// 必須の画面要素やSSR設定が欠けている場合は、処理を続けず初期化エラーにする。
function getRequiredElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);

  if (element === null) {
    throw new Error(`必須の画面要素が見つかりません: ${selector}`);
  }

  return element;
}

function getRequiredData(element: HTMLElement, name: string): string {
  const value = element.dataset[name];

  if (!value) {
    throw new Error(`必須の画面設定が見つかりません: ${name}`);
  }

  return value;
}

// 一覧・入力パネル・破棄確認で使う画面要素を取得する。
const tableElement = getRequiredElement<HTMLElement>("#data-table");
const loadingStatus = getRequiredElement<HTMLElement>("#list-loading-status");
const loadError = getRequiredElement<HTMLElement>("#list-load-error");
const loadErrorMessage = getRequiredElement<HTMLElement>("#list-load-error-message");
const authError = getRequiredElement<HTMLElement>("#list-auth-error");
const retryButton = getRequiredElement<HTMLButtonElement>("#retry-list-load");
const pagination = getRequiredElement<HTMLElement>("#list-pagination");
const paginationTotalCount = getRequiredElement<HTMLElement>("#pagination-total-count");
const paginationRange = getRequiredElement<HTMLElement>("#pagination-range");
const paginationCurrentPage = getRequiredElement<HTMLElement>("#pagination-current-page");
const paginationTotalPages = getRequiredElement<HTMLElement>("#pagination-total-pages");
const paginationFirst = getRequiredElement<HTMLButtonElement>("#pagination-first");
const paginationPrevious = getRequiredElement<HTMLButtonElement>("#pagination-previous");
const paginationNext = getRequiredElement<HTMLButtonElement>("#pagination-next");
const paginationLast = getRequiredElement<HTMLButtonElement>("#pagination-last");
const saveSuccess = getRequiredElement<HTMLElement>("#record-save-success");
const editPanel = getRequiredElement<HTMLElement>("#record-edit-panel");
const panelTitle = getRequiredElement<HTMLElement>("#record-edit-panel-title");
const openButton = getRequiredElement<HTMLButtonElement>("#open-record-edit-panel");
const closeButton = getRequiredElement<HTMLButtonElement>("#request-close-edit-panel");
const cancelButton = getRequiredElement<HTMLButtonElement>("#request-cancel-edit");
const recordForm = getRequiredElement<HTMLFormElement>("#record-form");
const formStatus = getRequiredElement<HTMLElement>("#record-form-status");
const idInput = getRequiredElement<HTMLInputElement>("#record-id");
const contentInput = getRequiredElement<HTMLTextAreaElement>("#record-value");
const contentError = getRequiredElement<HTMLElement>("#record-value-error");
const saveError = getRequiredElement<HTMLElement>("#record-save-error");
const noChangeNotice = getRequiredElement<HTMLElement>("#record-no-change");
const saveButton = getRequiredElement<HTMLButtonElement>("#record-save");
const requestDeleteButton = getRequiredElement<HTMLButtonElement>("#request-delete-record");
const confirmationElement = getRequiredElement<HTMLElement>("#discard-edit-confirmation");
const continueButton = getRequiredElement<HTMLButtonElement>("#continue-editing");
const discardButton = getRequiredElement<HTMLButtonElement>("#discard-editing");
const deleteConfirmationElement = getRequiredElement<HTMLElement>(
  "#delete-record-confirmation",
);
const deleteConfirmationDescription = getRequiredElement<HTMLElement>(
  "#delete-record-confirmation-description",
);
const deleteRecordId = getRequiredElement<HTMLElement>("#delete-record-id");
const deleteRecordValue = getRequiredElement<HTMLElement>("#delete-record-value");
const cancelDeleteButton = getRequiredElement<HTMLButtonElement>("#cancel-delete-record");
const confirmDeleteButton = getRequiredElement<HTMLButtonElement>("#confirm-delete-record");

// 認証後のSSR HTMLから、保護対象のテーブル・列・表示設定を受け取る。
const tableName = getRequiredData(tableElement, "tableName") as SampleTableName;
const idField = getRequiredData(tableElement, "idField") as SampleIdField;
const contentField = getRequiredData(
  tableElement,
  "contentField",
) as RequiredStringInsertField;
const idTitle = getRequiredData(tableElement, "idTitle");
const contentTitle = getRequiredData(tableElement, "contentTitle");
const emptyMessage = getRequiredData(tableElement, "emptyMessage");
const pageSize = Number(getRequiredData(tableElement, "pageSize"));
if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
  throw new Error("1ページの表示件数は1以上の整数で設定してください。");
}
const createTitle = getRequiredData(recordForm, "createTitle");
const editTitle = getRequiredData(recordForm, "editTitle");
const autoIdLabel = getRequiredData(recordForm, "autoIdLabel");
const createStatus = getRequiredData(recordForm, "createStatus");
const editStatus = getRequiredData(recordForm, "editStatus");
const savingStatus = getRequiredData(recordForm, "savingStatus");
const updatingStatus = getRequiredData(recordForm, "updatingStatus");
const savingButtonLabel = getRequiredData(recordForm, "savingButtonLabel");
const updatingButtonLabel = getRequiredData(recordForm, "updatingButtonLabel");
const createSuccessMessage = getRequiredData(saveSuccess, "createMessage");
const updateSuccessMessage = getRequiredData(saveSuccess, "updateMessage");
const deleteSuccessMessage = getRequiredData(saveSuccess, "deleteMessage");
const listLoadErrorMessage = getRequiredData(loadErrorMessage, "loadMessage");
const deleteResultErrorMessage = getRequiredData(loadErrorMessage, "deleteMessage");
const saveResultUnknownMessage = getRequiredData(
  loadErrorMessage,
  "saveResultUnknownMessage",
);
const deleteConfirmMessage = getRequiredData(deleteConfirmationDescription, "confirmMessage");
const deletingMessage = getRequiredData(deleteConfirmationDescription, "deletingMessage");
const deletingButtonLabel = getRequiredData(confirmDeleteButton, "deletingLabel");
const defaultSaveButtonLabel = saveButton.textContent?.trim() ?? "";
const defaultDeleteButtonLabel = confirmDeleteButton.textContent?.trim() ?? "";

// Bootstrap部品、Supabaseクライアント、通信中断判定用の状態を初期化する。
const offcanvas = Offcanvas.getOrCreateInstance(editPanel);
const confirmation = Modal.getOrCreateInstance(confirmationElement);
const deleteConfirmation = Modal.getOrCreateInstance(deleteConfirmationElement);
const supabase = createSupabaseBrowserClient();
let discardAfterConfirmation = false;
let isLoading = false;
let isSaving = false;
let isDeleting = false;
let isTableBuilt = false;
let loadGeneration = 0;
let mutationGeneration = 0;
let listState: ListState = "loading";
let panelMode: PanelMode = "idle";
let selectedRecordId: number | null = null;
let originalContent = "";
let currentPage = 1;
let totalCount = 0;
let totalPages = 1;

// TabulatorをID降順の読み取り専用一覧として初期化する。
const table = new Tabulator(tableElement, {
  data: [],
  index: idField,
  columns: [
    {
      title: idTitle,
      field: idField,
      sorter: "number",
      width: 120,
      hozAlign: "right",
      headerHozAlign: "right",
      headerSort: false,
      formatter: "plaintext",
    },
    {
      title: contentTitle,
      field: contentField,
      sorter: "string",
      minWidth: 240,
      widthGrow: 1,
      headerSort: false,
      formatter: "textarea",
    },
  ],
  layout: "fitColumns",
  placeholder: emptyMessage,
  selectableRows: 1,
  selectableRowsPersistence: false,
});

// 入力エラー・保存エラーの表示を初期状態へ戻す。
function clearFormMessages() {
  contentInput.classList.remove("is-invalid");
  contentInput.removeAttribute("aria-invalid");
  contentError.hidden = true;
  saveError.hidden = true;
  noChangeNotice.hidden = true;
}

// 一覧状態と保存状態に合わせて、新規作成ボタンの有効・無効を切り替える。
function updateOpenButton() {
  openButton.disabled = listState !== "success" || isSaving || isDeleting;
}

// 現在位置と総件数を表示し、移動できない方向や編集中のページ操作を止める。
function updatePagination() {
  const firstRow = totalCount === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const lastRow = totalCount === 0 ? 0 : Math.min(currentPage * pageSize, totalCount);
  paginationTotalCount.textContent = String(totalCount);
  paginationRange.textContent = totalCount === 0 ? "0件" : `${firstRow}～${lastRow}件目`;
  paginationCurrentPage.textContent = String(currentPage);
  paginationTotalPages.textContent = String(totalPages);

  const interactionDisabled =
    listState !== "success" ||
    isLoading ||
    isSaving ||
    isDeleting ||
    panelMode !== "idle" ||
    totalCount === 0;
  paginationFirst.disabled = interactionDisabled || currentPage <= 1;
  paginationPrevious.disabled = interactionDisabled || currentPage <= 1;
  paginationNext.disabled = interactionDisabled || currentPage >= totalPages;
  paginationLast.disabled = interactionDisabled || currentPage >= totalPages;
}

// 保存中は入力と閉じる操作を止め、重複保存を防ぐ。
function setSaving(saving: boolean) {
  isSaving = saving;
  const isEditable = panelMode === "create" || panelMode === "edit";
  contentInput.disabled = saving || isDeleting || !isEditable;
  saveButton.disabled = saving || isDeleting || !isEditable;
  closeButton.disabled = saving || isDeleting;
  cancelButton.disabled = saving || isDeleting;
  requestDeleteButton.hidden = panelMode !== "edit";
  requestDeleteButton.disabled = saving || isDeleting || panelMode !== "edit";
  saveButton.textContent = saving
    ? panelMode === "create"
      ? savingButtonLabel
      : updatingButtonLabel
    : defaultSaveButtonLabel;
  formStatus.textContent = saving
    ? panelMode === "create"
      ? savingStatus
      : updatingStatus
    : panelMode === "create"
      ? createStatus
      : editStatus;
  updateOpenButton();
  updatePagination();
}

// 削除中は確認画面と背後の編集操作を止め、重複DELETEを防ぐ。
function setDeleting(deleting: boolean) {
  isDeleting = deleting;
  cancelDeleteButton.disabled = deleting;
  confirmDeleteButton.disabled = deleting;
  confirmDeleteButton.textContent = deleting ? deletingButtonLabel : defaultDeleteButtonLabel;
  deleteConfirmationDescription.textContent = deleting
    ? deletingMessage
    : deleteConfirmMessage;
  setSaving(isSaving);
}

// パネルの値と表示状態を、行を選択していない初期状態へ戻す。
function resetPanelState() {
  panelMode = "idle";
  panelTitle.textContent = editTitle;
  idInput.value = "";
  contentInput.value = "";
  selectedRecordId = null;
  originalContent = "";
  clearFormMessages();
  setSaving(false);
}

// 新規作成モードでパネルを開き、内容欄へ入力できる状態にする。
function showCreatePanel() {
  panelMode = "create";
  panelTitle.textContent = createTitle;
  idInput.value = autoIdLabel;
  contentInput.value = "";
  selectedRecordId = null;
  originalContent = "";
  saveSuccess.hidden = true;
  clearFormMessages();
  setSaving(false);
  offcanvas.show();
  requestAnimationFrame(() => contentInput.focus());
}

// 行選択時は編集モードでパネルを開き、元の値と対象IDを保持する。
function showEditPanel(row: DisplayRow) {
  panelMode = "edit";
  panelTitle.textContent = editTitle;
  selectedRecordId = Number(row[idField]);
  originalContent = String(row[contentField]);
  idInput.value = String(selectedRecordId);
  contentInput.value = originalContent;
  saveSuccess.hidden = true;
  clearFormMessages();
  setSaving(false);
  offcanvas.show();
}

// 再取得・認証切れ・破棄時に、選択とパネル内の一時データをまとめて消す。
function clearSelectionAndPanel() {
  mutationGeneration += 1;
  discardAfterConfirmation = false;
  if (isTableBuilt) {
    table.deselectRow();
  }
  resetPanelState();
  confirmation.hide();
  setDeleting(false);
  deleteConfirmation.hide();
  offcanvas.hide();
}

// 読込中・正常・一般エラー・認証エラーの一覧表示を切り替える。
function showState(state: ListState) {
  listState = state;
  loadingStatus.hidden = state !== "loading";
  loadError.hidden = state !== "error";
  authError.hidden = state !== "auth-error";
  tableElement.hidden = state !== "success";
  pagination.hidden = state !== "success";
  tableElement.setAttribute("aria-busy", state === "loading" ? "true" : "false");
  updateOpenButton();
  updatePagination();
}

// Data APIから返った値が、一覧へ表示できる1行の形か確認する。
function isDisplayRow(value: unknown): value is DisplayRow {
  return isSampleDisplayRow(value, idField, contentField);
}

// 空・空白だけ・201文字以上の入力を、画面内のメッセージで案内する。
function showContentValidationError() {
  contentInput.classList.add("is-invalid");
  contentInput.setAttribute("aria-invalid", "true");
  contentError.hidden = false;
  contentInput.focus();
}

// 認証切れ時は業務データを消し、以後の操作をログイン案内へ切り替える。
function handleAuthenticationError() {
  loadGeneration += 1;
  isLoading = false;
  retryButton.disabled = false;
  clearSelectionAndPanel();
  resetCsvImport();
  saveSuccess.hidden = true;
  if (isTableBuilt) {
    void table.setData([]);
  }
  showState("auth-error");
}

// DB保存後に一覧反映だけ失敗した場合は、再保存させず一覧再読込を案内する。
function handleSavedButNotDisplayed(successMessage: string) {
  resetPanelState();
  offcanvas.hide();
  saveSuccess.textContent = successMessage;
  saveSuccess.hidden = false;
  retryButton.disabled = false;
  showState("error");
}

// 保存結果を確認できない場合は成功と断定せず、再保存を止めて一覧再読込を求める。
function handleSaveResultUnknown() {
  resetPanelState();
  offcanvas.hide();
  saveSuccess.hidden = true;
  loadErrorMessage.textContent = saveResultUnknownMessage;
  retryButton.disabled = false;
  showState("error");
}

// DELETEの成否や一覧反映を確定できない場合は、一覧を空にして再取得を求める。
async function handleDeleteResultUnknown() {
  mutationGeneration += 1;
  setDeleting(false);
  deleteConfirmation.hide();
  if (isTableBuilt) {
    table.deselectRow();
    await table.setData([]);
  }
  resetPanelState();
  offcanvas.hide();
  saveSuccess.hidden = true;
  loadErrorMessage.textContent = deleteResultErrorMessage;
  retryButton.disabled = false;
  showState("error");
}

// 行選択を入力パネルへ反映する。
table.on("rowSelectionChanged", (selectedData) => {
  const selectedRow = selectedData[0];

  if (!isDisplayRow(selectedRow)) {
    resetPanelState();
    return;
  }

  showEditPanel(selectedRow);
});

// 「＋」から新規作成モードを開始する。
openButton.addEventListener("click", () => {
  if (isTableBuilt) {
    table.deselectRow();
  }
  showCreatePanel();
});

// 再入力を始めたら、直前の入力・保存エラー表示を消す。
contentInput.addEventListener("input", () => {
  clearFormMessages();
});

// 編集中の行を削除対象として確認画面に表示する。
requestDeleteButton.addEventListener("click", () => {
  if (
    panelMode !== "edit" ||
    selectedRecordId === null ||
    isSaving ||
    isDeleting
  ) {
    return;
  }

  deleteRecordId.textContent = String(selectedRecordId);
  deleteRecordValue.textContent = originalContent;
  deleteConfirmationDescription.textContent = deleteConfirmMessage;
  deleteConfirmation.show();
});

cancelDeleteButton.addEventListener("click", () => {
  if (!isDeleting) {
    deleteConfirmation.hide();
  }
});

confirmDeleteButton.addEventListener("click", () => {
  if (panelMode === "edit" && selectedRecordId !== null && !isDeleting) {
    void deleteSelectedRecord(selectedRecordId);
  }
});

// 保存前に前後空白を除去し、1～200文字の場合だけ追加または更新する。
recordForm.addEventListener("submit", (event) => {
  event.preventDefault();

  if (isSaving || !isTableBuilt) {
    return;
  }

  const { normalizedContent, isValid } = validateSampleContent(contentInput.value);
  contentInput.value = normalizedContent;
  clearFormMessages();

  if (!isValid) {
    showContentValidationError();
    return;
  }

  if (panelMode === "create") {
    void saveNewRecord(normalizedContent);
    return;
  }

  if (panelMode !== "edit" || selectedRecordId === null) {
    return;
  }

  if (isSampleContentUnchanged(normalizedContent, originalContent)) {
    noChangeNotice.hidden = false;
    contentInput.focus();
    return;
  }

  void saveUpdatedRecord(selectedRecordId, normalizedContent);
});

// Data APIへ1行だけINSERTし、成功後は新しい行が属する先頭ページを再取得する。
async function saveNewRecord(content: string) {
  const currentGeneration = ++mutationGeneration;
  const insertPayload = {
    [contentField]: content,
  } satisfies SampleInsert;
  setSaving(true);

  const { data, error, status } = await supabase
    .from(tableName)
    .insert(insertPayload)
    .select(`${idField},${contentField}`);

  if (currentGeneration !== mutationGeneration) {
    return;
  }

  if (error) {
    if (status === 401) {
      handleAuthenticationError();
      return;
    }

    setSaving(false);
    saveError.hidden = false;
    contentInput.focus();
    return;
  }

  if (!isConfirmedSampleInsertResponse(data, idField, contentField)) {
    handleSaveResultUnknown();
    return;
  }

  resetPanelState();
  offcanvas.hide();
  const loadOutcome = await loadRows(1);
  if (loadOutcome !== "auth-error" && loadOutcome !== "stale") {
    saveSuccess.textContent = createSuccessMessage;
    saveSuccess.hidden = false;
  }
}

// 選択した主キーと完全一致する1行の内容だけをUPDATEする。
async function saveUpdatedRecord(recordId: number, content: string) {
  const currentGeneration = ++mutationGeneration;
  const updatePayload = {
    [contentField]: content,
  } satisfies SampleUpdate;
  setSaving(true);

  const { data, error, status } = await supabase
    .from(tableName)
    .update(updatePayload)
    .eq(idField, recordId)
    .select(`${idField},${contentField}`);

  if (currentGeneration !== mutationGeneration) {
    return;
  }

  if (error) {
    if (status === 401) {
      handleAuthenticationError();
      return;
    }

    setSaving(false);
    saveError.hidden = false;
    contentInput.focus();
    return;
  }

  const updateResponse = classifySampleUpdateResponse(
    data,
    recordId,
    idField,
    contentField,
  );

  // 0件・複数件・配列以外では、入力を残して再試行できる保存エラーにする。
  if (updateResponse.outcome === "save-error") {
    setSaving(false);
    saveError.hidden = false;
    contentInput.focus();
    return;
  }

  // 形式不正・別IDでは成功と断定せず、再保存しないよう一覧再読込を求める。
  if (updateResponse.outcome === "result-unknown") {
    handleSaveResultUnknown();
    return;
  }

  const targetRow = table.getRow(recordId);
  if (!targetRow) {
    handleSavedButNotDisplayed(updateSuccessMessage);
    return;
  }

  try {
    await targetRow.update(updateResponse.row);
  } catch {
    handleSavedButNotDisplayed(updateSuccessMessage);
    return;
  }

  if (currentGeneration !== mutationGeneration) {
    await table.setData([]);
    return;
  }

  table.deselectRow();
  resetPanelState();
  offcanvas.hide();
  saveSuccess.textContent = updateSuccessMessage;
  saveSuccess.hidden = false;
  showState("success");
  table.redraw(true);
}

// 明示確認された主キーと完全一致する1行だけをDELETEし、現在ページを再取得する。
async function deleteSelectedRecord(recordId: number) {
  const currentGeneration = ++mutationGeneration;
  setDeleting(true);

  const { data, error, status } = await supabase
    .from(tableName)
    .delete()
    .eq(idField, recordId)
    .select(`${idField},${contentField}`);

  if (currentGeneration !== mutationGeneration) {
    return;
  }

  if (error) {
    if (status === 401) {
      handleAuthenticationError();
      return;
    }

    await handleDeleteResultUnknown();
    return;
  }

  // 0件・複数件・別IDは成功扱いにせず、一覧を再取得するまで操作を止める。
  if (
    !Array.isArray(data) ||
    data.length !== 1 ||
    !isDisplayRow(data[0]) ||
    data[0][idField] !== recordId
  ) {
    await handleDeleteResultUnknown();
    return;
  }

  setDeleting(false);
  deleteConfirmation.hide();
  resetPanelState();
  offcanvas.hide();
  const loadOutcome = await loadRows(currentPage);
  if (loadOutcome !== "auth-error" && loadOutcome !== "stale") {
    saveSuccess.textContent = deleteSuccessMessage;
    saveSuccess.hidden = false;
  }
}

// 閉じる・キャンセルでは、入力を破棄する前に確認画面を表示する。
const requestPanelClose = () => {
  if (!isSaving && !isDeleting) {
    confirmation.show();
  }
};
closeButton.addEventListener("click", requestPanelClose);
cancelButton.addEventListener("click", requestPanelClose);
continueButton.addEventListener("click", () => confirmation.hide());
discardButton.addEventListener("click", () => {
  discardAfterConfirmation = true;
  confirmation.hide();
});

// 「破棄して閉じる」が選ばれた場合だけ、選択と入力値を消して閉じる。
confirmationElement.addEventListener("hidden.bs.modal", () => {
  if (!discardAfterConfirmation) {
    return;
  }

  discardAfterConfirmation = false;
  mutationGeneration += 1;
  if (isTableBuilt) {
    table.deselectRow();
  }
  resetPanelState();
  offcanvas.hide();
});

// パネルの表示状態を、新規作成ボタンのaria属性へ反映する。
editPanel.addEventListener("show.bs.offcanvas", () => {
  openButton.setAttribute("aria-expanded", "true");
});
editPanel.addEventListener("hidden.bs.offcanvas", () => {
  openButton.setAttribute("aria-expanded", "false");
  updateOpenButton();
  updatePagination();
});

// Data APIからID降順の必要範囲と総件数だけを取得し、古い応答の上書きを防ぐ。
async function loadRows(requestedPage = currentPage): Promise<LoadOutcome> {
  if (isLoading) {
    return "stale";
  }

  isLoading = true;
  loadErrorMessage.textContent = listLoadErrorMessage;
  const currentGeneration = ++loadGeneration;
  retryButton.disabled = true;
  saveSuccess.hidden = true;
  clearSelectionAndPanel();
  await table.setData([]);
  showState("loading");
  let targetPage = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;

  while (true) {
    const rangeStart = (targetPage - 1) * pageSize;
    const rangeEnd = rangeStart + pageSize - 1;
    const { data, error, status, count } = await supabase
      .from(tableName)
      .select(`${idField},${contentField}`, { count: "exact" })
      .order(idField, { ascending: false })
      .range(rangeStart, rangeEnd);

    if (currentGeneration !== loadGeneration) {
      return "stale";
    }

    if (error) {
      // 削除等で要求ページが消えた場合だけ件数を再確認し、最後の有効ページへ補正する。
      if (status === 416) {
        const countResult = await supabase
          .from(tableName)
          .select(idField, { count: "exact", head: true });

        if (currentGeneration !== loadGeneration) {
          return "stale";
        }

        if (countResult.error) {
          await table.setData([]);
          const outcome = countResult.status === 401 ? "auth-error" : "error";
          showState(outcome);
          retryButton.disabled = false;
          isLoading = false;
          return outcome;
        }

        const correctedCount = countResult.count;
        if (correctedCount !== null && Number.isSafeInteger(correctedCount) && correctedCount >= 0) {
          const correctedTotalPages = Math.max(1, Math.ceil(correctedCount / pageSize));

          if (correctedCount === 0) {
            await table.setData([]);
            currentPage = 1;
            totalCount = 0;
            totalPages = 1;
            isLoading = false;
            showState("success");
            retryButton.disabled = false;
            return "success";
          }

          if (targetPage > correctedTotalPages) {
            targetPage = correctedTotalPages;
            continue;
          }
        }
      }

      await table.setData([]);
      const outcome = status === 401 ? "auth-error" : "error";
      showState(outcome);
      retryButton.disabled = false;
      isLoading = false;
      return outcome;
    }

    if (
      count === null ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      !Array.isArray(data) ||
      data.length > pageSize ||
      !data.every(isDisplayRow)
    ) {
      await table.setData([]);
      showState("error");
      retryButton.disabled = false;
      isLoading = false;
      return "error";
    }

    const loadedTotalPages = Math.max(1, Math.ceil(count / pageSize));
    if (count > 0 && targetPage > loadedTotalPages) {
      targetPage = loadedTotalPages;
      continue;
    }

    await table.setData(data);

    if (currentGeneration !== loadGeneration) {
      await table.setData([]);
      return "stale";
    }

    currentPage = count === 0 ? 1 : targetPage;
    totalCount = count;
    totalPages = loadedTotalPages;
    isLoading = false;
    showState("success");
    table.redraw(true);
    retryButton.disabled = false;
    return "success";
  }
}

paginationFirst.addEventListener("click", () => void loadRows(1));
paginationPrevious.addEventListener("click", () => void loadRows(currentPage - 1));
paginationNext.addEventListener("click", () => void loadRows(currentPage + 1));
paginationLast.addEventListener("click", () => void loadRows(totalPages));

// 一覧取得失敗時の手動再読込だけを許可する。
retryButton.addEventListener("click", () => {
  void loadRows();
});

// ---- CSV一括追加 ----
// 関数名・見出し・上限・表示文言は、認証後のSSR HTMLから受け取る。
const csvPanel = getRequiredElement<HTMLElement>("#csv-import-panel");
const csvForm = getRequiredElement<HTMLFormElement>("#csv-import-form");
const csvFileInput = getRequiredElement<HTMLInputElement>("#csv-import-file");
const csvStatus = getRequiredElement<HTMLElement>("#csv-import-status");
const csvSubmitButton = getRequiredElement<HTMLButtonElement>("#csv-import-submit");
const csvClearButton = getRequiredElement<HTMLButtonElement>("#csv-import-clear");
const csvCloseButton = getRequiredElement<HTMLButtonElement>("#csv-import-panel .btn-close");
const csvResult = getRequiredElement<HTMLElement>("#csv-import-result");
const csvConfirmationElement = getRequiredElement<HTMLElement>("#csv-import-confirmation");
const csvConfirmCount = getRequiredElement<HTMLElement>("#csv-import-confirm-count");
const csvCancelConfirmButton = getRequiredElement<HTMLButtonElement>("#cancel-csv-import");
const csvConfirmButton = getRequiredElement<HTMLButtonElement>("#confirm-csv-import");

const importFunctionName = getRequiredData(csvPanel, "functionName");
const csvMaxBytes = Number(getRequiredData(csvPanel, "maxBytes"));
const csvMaxRecords = Number(getRequiredData(csvPanel, "maxRecords"));
if (!Number.isSafeInteger(csvMaxBytes) || csvMaxBytes < 1) {
  throw new Error("CSVの上限サイズは1以上の整数で設定してください。");
}
if (!Number.isSafeInteger(csvMaxRecords) || csvMaxRecords < 1) {
  throw new Error("CSVの上限件数は1以上の整数で設定してください。");
}
const csvNoFileMessage = getRequiredData(csvPanel, "noFileMessage");
const csvSelectedMessage = getRequiredData(csvPanel, "selectedMessage");
const csvSendingMessage = getRequiredData(csvPanel, "sendingMessage");
const csvSendingLabel = getRequiredData(csvPanel, "sendingLabel");
const csvInvalidFileMessage = getRequiredData(csvPanel, "invalidFileMessage");
const csvTooLargeMessage = getRequiredData(csvPanel, "tooLargeMessage");
const csvInvalidRecordsPrefix = getRequiredData(csvPanel, "invalidRecordsPrefix");
const csvInvalidRecordsSuffix = getRequiredData(csvPanel, "invalidRecordsSuffix");
const csvForbiddenMessage = getRequiredData(csvPanel, "forbiddenMessage");
const csvNotSavedMessage = getRequiredData(csvPanel, "notSavedMessage");
const importSuccessTemplate = getRequiredData(saveSuccess, "importMessage");
const importResultUnknownMessage = getRequiredData(
  loadErrorMessage,
  "importResultUnknownMessage",
);
const defaultCsvConfirmLabel = csvConfirmButton.textContent?.trim() ?? "";
const defaultCsvSubmitLabel = csvSubmitButton.textContent?.trim() ?? "";

const csvOffcanvas = Offcanvas.getOrCreateInstance(csvPanel);
const csvConfirmation = Modal.getOrCreateInstance(csvConfirmationElement);
let isCsvSending = false;
let csvSelectToken = 0;

// ログイン中のセッションで関数を1回呼び、HTTP応答（ステータスと本文）か、応答なしかを返す。SDKは自動で再送しない。
async function invokeImportFunction(bytes: ArrayBuffer): Promise<FunctionCallResult> {
  try {
    const { data, error, response } = await supabase.functions.invoke(importFunctionName, {
      method: "POST",
      headers: { "Content-Type": "text/csv; charset=utf-8" },
      body: bytes,
    });

    if (error === null) {
      return { kind: "response", status: response?.status ?? 200, body: data };
    }

    if (error instanceof FunctionsHttpError && error.context instanceof Response) {
      let body: unknown;
      try {
        body = await error.context.json();
      } catch {
        body = undefined;
      }
      return { kind: "response", status: error.context.status, body };
    }

    return { kind: "no-response" };
  } catch {
    return { kind: "no-response" };
  }
}

const importFlow = createImportFlow(
  { header: getRequiredData(csvPanel, "header"), maxBytes: csvMaxBytes, maxRecords: csvMaxRecords },
  {
    invoke: invokeImportFunction,
    // 追加成功後は、パネルを閉じて、新しい行が属する先頭ページを再取得する。
    reloadList: async () => {
      csvOffcanvas.hide();
      return loadRows(1);
    },
  },
);

function setCsvStatus(message: string) {
  csvStatus.textContent = message;
}

function showCsvResult(message: string) {
  csvResult.className = "alert alert-danger";
  csvResult.textContent = message;
}

function clearCsvResult() {
  csvResult.className = "";
  csvResult.textContent = "";
}

function idleCsvStatus() {
  return importFlow.hasSelection ? csvSelectedMessage : csvNoFileMessage;
}

// 選択がない・送信中は「送信」を押せなくする。
function updateCsvSubmit() {
  csvSubmitButton.disabled = isCsvSending || !importFlow.hasSelection;
}

// 送信中は、ファイル選択・取消・閉じる・確認の操作を止め、二重送信を防ぐ。
function setCsvSending(sending: boolean) {
  isCsvSending = sending;
  csvFileInput.disabled = sending;
  csvClearButton.disabled = sending;
  csvCloseButton.disabled = sending;
  csvCancelConfirmButton.disabled = sending;
  csvConfirmButton.disabled = sending;
  csvConfirmButton.textContent = sending ? csvSendingLabel : defaultCsvConfirmLabel;
  csvSubmitButton.textContent = sending ? csvSendingLabel : defaultCsvSubmitLabel;
  setCsvStatus(sending ? csvSendingMessage : idleCsvStatus());
  updateCsvSubmit();
}

// 選択・結果表示・確認ダイアログ・パネルをまとめて初期状態へ戻す（ログイン切れ時など）。
function resetCsvImport() {
  csvConfirmation.hide();
  csvOffcanvas.hide();
  csvForm.reset();
  setCsvSending(false);
}

// 追加結果を確認できない場合は、成功と断定せず、再送せずに一覧の再読み込みを案内する。
function handleImportResultUnknown() {
  csvConfirmation.hide();
  csvOffcanvas.hide();
  csvForm.reset();
  resetPanelState();
  offcanvas.hide();
  saveSuccess.hidden = true;
  loadErrorMessage.textContent = importResultUnknownMessage;
  retryButton.disabled = false;
  showState("error");
}

// 送信結果に応じて、表示を切り替える。
function showImportOutcome(outcome: ImportOutcome) {
  switch (outcome.kind) {
    case "ignored":
      return;
    case "success":
      if (outcome.listOutcome !== "auth-error" && outcome.listOutcome !== "stale") {
        saveSuccess.textContent = importSuccessTemplate.replace(
          "{count}",
          String(outcome.insertedCount),
        );
        saveSuccess.hidden = false;
      }
      return;
    case "unauthenticated":
      handleAuthenticationError();
      return;
    case "unknown":
      handleImportResultUnknown();
      return;
    case "invalid-file":
      showCsvResult(csvInvalidFileMessage);
      return;
    case "too-large":
      showCsvResult(csvTooLargeMessage);
      return;
    case "invalid-records":
      showCsvResult(
        `${csvInvalidRecordsPrefix}${outcome.recordNumbers.join("、")}${csvInvalidRecordsSuffix}`,
      );
      return;
    case "forbidden":
      showCsvResult(csvForbiddenMessage);
      return;
    case "not-saved":
      showCsvResult(csvNotSavedMessage);
      return;
  }
}

// 確認ダイアログで「送信する」が選ばれた場合だけ、関数を1回呼ぶ。
async function runCsvImport() {
  if (isCsvSending || !importFlow.hasSelection) {
    return;
  }

  clearCsvResult();
  setCsvSending(true);
  const outcome = await importFlow.send();
  setCsvSending(false);
  csvConfirmation.hide();
  showImportOutcome(outcome);
}

// ファイルを選ぶと、画面で事前確認する。通信はしない。
csvFileInput.addEventListener("change", () => {
  void (async () => {
    const token = ++csvSelectToken;
    clearCsvResult();
    updateCsvSubmit();
    const selection = await importFlow.select(csvFileInput.files?.[0] ?? null);

    // 選び直し・取消の途中で終わった古い確認結果は使わない。
    if (token !== csvSelectToken) {
      return;
    }

    if (selection.kind === "too-large") {
      showCsvResult(csvTooLargeMessage);
    } else if (selection.kind === "invalid-file") {
      showCsvResult(csvInvalidFileMessage);
    }
    setCsvStatus(idleCsvStatus());
    updateCsvSubmit();
  })();
});

// 「選択を取消」（フォームのリセット）で、選んだCSVと結果表示を消す。
csvForm.addEventListener("reset", () => {
  csvSelectToken += 1;
  importFlow.clear();
  clearCsvResult();
  setCsvStatus(csvNoFileMessage);
  csvSubmitButton.disabled = true;
});

// 「送信」では、まず件数を確認ダイアログに表示する。取消・閉じるでは通信しない。
csvSubmitButton.addEventListener("click", () => {
  if (isCsvSending || !importFlow.hasSelection) {
    return;
  }

  csvConfirmCount.textContent = String(importFlow.recordCount);
  csvConfirmation.show();
});
csvCancelConfirmButton.addEventListener("click", () => {
  if (!isCsvSending) {
    csvConfirmation.hide();
  }
});
csvConfirmButton.addEventListener("click", () => {
  void runCsvImport();
});

// パネルを閉じたら、選んだCSVと結果表示を残さない。
csvPanel.addEventListener("hidden.bs.offcanvas", () => {
  csvForm.reset();
});

// SDKがログアウトを通知したら、画面に保持した業務データを消す。
supabase.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_OUT") {
    handleAuthenticationError();
  }
});

// Tabulatorの初期化完了後にだけ、最初の一覧取得を開始する。
table.on("tableBuilt", () => {
  isTableBuilt = true;
  void loadRows();
});
