/** The Wingman mark: two wings meeting, drawn as one stroke. */
export function Mark({ size = 24 }: { size?: number }) {
  return (
    <svg className="wm-mark" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M2.5 6.5c2.6 7 5.2 10.5 7 10.5 1.5 0 2-3.2 2.5-6.4.5 3.2 1 6.4 2.5 6.4 1.8 0 4.4-3.5 7-10.5"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
