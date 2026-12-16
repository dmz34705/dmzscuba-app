// The size of an editor's preview area, held still while the keyboard is up.
//
// The photo editors lift their controls above the keyboard by padding the
// screen, which squeezes the flex:1 preview box. Fitting the photo to that
// squeezed box made it shrink while typing and jump back afterwards. Instead
// the box measured with the keyboard down is kept, the preview stays exactly
// where it was, and the controls simply cover its lower part until the
// keyboard closes.
//
// Use: <View onLayout={onLayout} style={{ flex: 1, overflow: 'hidden' }}>, size
// the preview from `box`, and while `frozen` position it with `pinnedOffset`.

import { useCallback, useRef, useState } from 'react';

export default function useStablePreviewBox(keyboardOverlap) {
  const [box, setBox] = useState(null);
  const keyboardUpRef = useRef(false);
  keyboardUpRef.current = keyboardOverlap > 0;
  const frozen = keyboardOverlap > 0 && box != null;

  const onLayout = useCallback((e) => {
    // Sizes reported while the keyboard is up are the squeezed box: ignore them.
    if (keyboardUpRef.current) return;
    const { width, height } = e.nativeEvent.layout;
    setBox((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
  }, []);

  // Where a centred item of this size sat before the keyboard opened.
  const pinnedOffset = (width, height) => (frozen
    ? { left: Math.round((box.width - width) / 2), position: 'absolute', top: Math.round((box.height - height) / 2) }
    : null);

  return { box, frozen, onLayout, pinnedOffset };
}
