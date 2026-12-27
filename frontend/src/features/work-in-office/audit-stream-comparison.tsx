type Stream = {
  days: string;
  ratio: string;
  balance: string;
};

export function AuditStreamComparison({
  approved,
  selfSubmitted,
  approvedLabel,
  selfSubmittedLabel,
  expectedLabel,
  balanceLabel,
}: {
  approved: Stream;
  selfSubmitted: Stream;
  approvedLabel: string;
  selfSubmittedLabel: string;
  expectedLabel: string;
  balanceLabel: string;
}) {
  const streams = [
    [approvedLabel, approved],
    [selfSubmittedLabel, selfSubmitted],
  ] as const;

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {streams.map(([label, stream]) => (
        <div
          className="stats stats-vertical bg-base-100 w-full shadow-sm"
          key={label}
        >
          <div className="stat gap-1 px-4 py-3">
            <div className="stat-title">{label}</div>
            <div className="stat-value text-2xl">{stream.ratio}</div>
            <div className="stat-desc">
              {stream.days} / {expectedLabel}
            </div>
            <div className="stat-desc">
              {balanceLabel}: {stream.balance}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
