/**
 * Times and dates: the mono font is for digits. A label that also has words in it ("Fri 18 Dec, 09:05",
 * "No time yet") keeps the words in the UI font and sets only the digit runs in mono; a label of digits
 * alone ("09:05", "5m") is mono as a whole. Wrap the output of the `lib/time` formatters in this
 * instead of putting `font-mono` on the element.
 */
export function Digits({ children }: { children: string }) {
  if (!/[A-Za-z]{3,}/.test(children)) return <span className="font-mono tabular-nums">{children}</span>;
  return (
    <>
      {children.split(/(\d[\d:–-]*\d|\d)/).map((part, i) =>
        i % 2 ? (
          <span key={i} className="font-mono tabular-nums">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}
