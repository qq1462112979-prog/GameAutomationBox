export { OpticalProvider, type OpticalProviderProps, type OpticalContextValue } from './OpticalProvider.js';
export {
  OpticalAnchorNav,
  type OpticalAnchorNavProps,
  type OpticalAnchorNavItem,
} from './OpticalAnchorNav.js';
export { OpticalCollapse, type OpticalCollapseProps } from './OpticalCollapse.js';
export {
  OpticalCollapsibleCard,
  type OpticalCollapsibleCardProps,
  type OpticalCollapsibleSurface,
} from './OpticalCollapsibleCard.js';
export {
  OpticalPopover,
  type OpticalPopoverProps,
  type OpticalPopoverAlign,
  type OpticalPopoverPlacement,
  type OpticalPopoverSplit,
  type OpticalPopoverRect,
} from './OpticalPopover.js';
export { OpticalScrollArea, type OpticalScrollAreaProps } from './OpticalScrollArea.js';
export {
  OpticalScrollEdgeFade,
  type OpticalScrollEdgeFadeProps,
} from './OpticalScrollEdgeFade.js';
export {
  OpticalSegmentedControl,
  type OpticalSegmentedControlProps,
  type OpticalSegmentedOption,
} from './OpticalSegmentedControl.js';
export {
  OpticalSelect,
  type OpticalSelectProps,
  type OpticalSelectOption,
} from './OpticalSelect.js';
export {
  OpticalSlideView,
  type OpticalSlideViewProps,
  type OpticalSlideDirection,
} from './OpticalSlideView.js';
export { useOpticalConfig } from './useOpticalConfig.js';
export { usePrismSpotlight } from './usePrismSpotlight.js';

/* v3.1 P0 primitives */
export {
  OpticalButton,
  type OpticalButtonProps,
  type OpticalButtonVariant,
  type OpticalButtonSize,
} from './OpticalButton.js';
export {
  OpticalBadge,
  type OpticalBadgeProps,
  type OpticalBadgeTone,
  type OpticalBadgeSize,
} from './OpticalBadge.js';
export { OpticalPageHeader, type OpticalPageHeaderProps } from './OpticalPageHeader.js';
export {
  OpticalFieldShell,
  OpticalInput,
  OpticalTextarea,
  type OpticalFieldSurface,
  type OpticalFieldSize,
  type OpticalFieldShellProps,
  type OpticalInputProps,
  type OpticalTextareaProps,
} from './OpticalInput.js';
export {
  OpticalSegmentedInput,
  type OpticalSegmentedInputProps,
  type OpticalSegmentedInputSegment,
  type OpticalSegmentedInputPreset,
} from './OpticalSegmentedInput.js';

/* v3.1 P1 overlays, modals, form primitives & sortable lists */
export {
  OpticalDrawer,
  type OpticalDrawerProps,
  type OpticalDrawerSide,
} from './OpticalDrawer.js';
export {
  OpticalModal,
  type OpticalModalProps,
  type OpticalModalSize,
} from './OpticalModal.js';
export {
  OpticalConfirmProvider,
  useOpticalConfirm,
  type OpticalConfirmOptions,
  type OpticalConfirmFn,
} from './OpticalConfirmProvider.js';
export {
  OpticalToastProvider,
  useOpticalToast,
  showOpticalToast,
  type OpticalToastTone,
  type OpticalToastShowOptions,
  type OpticalToastMethodOptions,
  type OpticalToastProviderProps,
  type OpticalToastApi,
} from './OpticalToastProvider.js';
export {
  OpticalContextMenuProvider,
  useOpticalContextMenu,
  type OpticalContextMenuItem,
  type OpticalContextMenuEventOrPosition,
  type OpticalContextMenuMeta,
  type OpticalContextMenuOpenOptions,
  type OpticalContextMenuContextValue,
} from './OpticalContextMenu.js';
export {
  OpticalFileTabs,
  type OpticalFileTabItem,
  type OpticalFileTabsProps,
} from './OpticalFileTabs.js';
export {
  OpticalSectionScope,
  OpticalSectionGroup,
  OpticalFormField,
  OpticalInlineSwitch,
  OpticalCheckbox,
  OpticalPairRow,
  OpticalPairGrid,
  OpticalSettingList,
  OpticalSettingRow,
  type OpticalSectionScopeProps,
  type OpticalSectionSurface,
  type OpticalSectionGroupProps,
  type OpticalFormFieldLayout,
  type OpticalFormFieldProps,
  type OpticalInlineSwitchProps,
  type OpticalCheckboxProps,
  type OpticalPairRowProps,
  type OpticalPairGridProps,
  type OpticalSettingListProps,
  type OpticalSettingRowProps,
} from './OpticalFormPrimitives.js';
export {
  OpticalSortableList,
  OpticalSortableDragHandle,
  reorderArray,
  type OpticalSortableDragHandleProps,
  type OpticalSortableDragHandleComponentProps,
  type OpticalSortableListItemControls,
  type OpticalSortableListProps,
} from './OpticalSortableList.js';

/* v3.1 hooks & helpers */
export {
  usePresence,
  supportsCssMotion,
  type PresenceState,
  type UsePresenceOptions,
} from './usePresence.js';
export {
  useAutoSave,
  OpticalSaveStatus,
  type OpticalAutoSaveStatus,
  type AutoSaveStatus,
  type OpticalAutoSaveContext,
  type AutoSaveContext,
  type UseAutoSaveOptions,
  type UseAutoSaveResult,
  type OpticalSaveStatusLabelMap,
  type OpticalSaveStatusProps,
} from './useAutoSave.js';
export {
  usePersistedState,
  readStoredJson,
  writeStoredJson,
  type UsePersistedStateOptions,
  type UsePersistedStateOptionsInput,
} from './usePersistedState.js';

/* Core engine, typography & overlay lock helpers */
export {
  getOpticalInitScript,
  type OpticalTheme,
  type OpticalPrismMode,
  type OpticalAmbientMode,
  type OpticalFontPreset,
  type OpticalConfig,
  type ResolvedOpticalConfig,
  type OpticalToastType,
  type OpticalToastAction,
  type OpticalToastPayload,
} from '../core/optical-engine.js';
export {
  OPTICAL_TYPOGRAPHY_STORAGE_KEY,
  OPTICAL_TYPOGRAPHY_ATTR,
  DEFAULT_OPTICAL_TYPOGRAPHY,
  isOpticalTypographyMode,
  readOpticalTypography,
  applyOpticalTypography,
  initOpticalTypography,
  type OpticalTypographyMode,
} from '../core/optical-typography.js';
export {
  acquireOverlayLock,
  releaseOverlayLock,
  getActiveOverlayCount,
  registerEscapeHandler,
  getTopEscapeHandler,
  resetOverlayLockForTests,
  type OpticalEscapeHandler,
} from '../core/overlay-lock.js';
