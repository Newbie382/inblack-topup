export default function LocaleLoading() {
  return (
    <div className="stack-md" role="status" aria-busy="true" aria-label="Loading">
      <div className="skeleton" style={{ height: 140 }} />
      <div className="grid-cards">
        <div className="skeleton" style={{ height: 190 }} />
        <div className="skeleton" style={{ height: 190 }} />
        <div className="skeleton" style={{ height: 190 }} />
        <div className="skeleton" style={{ height: 190 }} />
      </div>
    </div>
  );
}