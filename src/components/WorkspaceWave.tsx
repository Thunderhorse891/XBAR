// The same decorative linework is shared by the document meter and packet cover.
export function WorkspaceWave() {
  return (
    <svg className="xb-wave" viewBox="0 0 350 120" preserveAspectRatio="none" aria-hidden>
      {Array.from({ length: 19 }, (_, index) => (
        <path
          key={index}
          d={`M80 ${155 + index * 4} C175 ${110 - index * 6} 236 ${180 - index * 3} 380 ${14 - index * 6}`}
        />
      ))}
    </svg>
  );
}
