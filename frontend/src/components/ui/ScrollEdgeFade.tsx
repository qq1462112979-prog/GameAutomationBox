import {
  OpticalScrollEdgeFade,
  type OpticalScrollEdgeFadeProps,
} from "../../optical/react/index.js";

export type ScrollEdgeFadeProps = OpticalScrollEdgeFadeProps;

/**
 * Thin GAB alias over upstream `OpticalScrollEdgeFade` (`.optical-pb-scoped` +
 * leaf `.optical-pb-layer` smooth opacity transitions without Chromium Backdrop-Root snaps).
 */
export function ScrollEdgeFade(props: ScrollEdgeFadeProps) {
  return <OpticalScrollEdgeFade {...props} />;
}

export default ScrollEdgeFade;
