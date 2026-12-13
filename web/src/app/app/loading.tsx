export default function Loading() {
  return (
    <div className="cols three">
      {[0, 1, 2].map((n) => (
        <div key={n} className="skeleton" />
      ))}
    </div>
  )
}
