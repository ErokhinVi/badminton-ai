// Сетка 3x3 на половине корта: в каждой клетке число и доля, цвет по доле.
// Смотрим всегда с нашей стороны: на нашей половине сетка сверху, на их половине снизу.
import { fmt } from "@/lib/format";
import { zoneCells } from "@/lib/report";
import type { ZoneGrid as Grid } from "@/lib/types";

const ROWS = ["у сетки", "середина", "задняя линия"];
const COLS = ["слева", "центр", "справа"];

type Props = {
  grid: Grid;
  half: "us" | "them";
  /** Номера розыгрышей клетки, если удалось их найти и их число совпало с отчетом; иначе null. */
  idsFor?: (row: number, col: number) => number[] | null;
  onOpen?: (ids: number[], label: string) => void;
  unit: [string, string, string];
  /** share: в клетке только доля (для карты позиций, где сырые числа ничего не говорят). */
  mode?: "count" | "share";
};

export function ZoneGrid({ grid, half, idsFor, onOpen, unit, mode = "count" }: Props) {
  const cells = zoneCells(grid);
  const max = Math.max(...cells.map((c) => c.share), 0);
  const rowOrder = half === "us" ? [0, 1, 2] : [2, 1, 0];
  const rowLabel = (r: number) => ROWS[Math.round((r * (ROWS.length - 1)) / Math.max(1, grid.rows - 1))] ?? "";
  const colLabel = (c: number) => COLS[Math.round((c * (COLS.length - 1)) / Math.max(1, grid.cols - 1))] ?? "";
  return (
    <div className="zones" data-half={half}>
      {half === "us" && <p className="zones__net">сетка</p>}
      <table className="zones__table">
        <thead>
          <tr>
            <td />
            {Array.from({ length: grid.cols }, (_, c) => <th key={c} scope="col">{colLabel(c)}</th>)}
          </tr>
        </thead>
        <tbody>
          {rowOrder.filter((r) => r < grid.rows).map((r) => (
            <tr key={r}>
              <th scope="row">{rowLabel(r)}</th>
              {Array.from({ length: grid.cols }, (_, c) => {
                const cell = cells[r * grid.cols + c];
                const k = max ? cell.share / max : 0;
                const ids = cell.count && idsFor ? idsFor(r, c) : null;
                const label = `${rowLabel(r)}, ${colLabel(c)}`;
                const share = `${fmt.pct(cell.count, grid.total)}%`;
                const body =
                  mode === "share" ? (
                    <span className="zones__count num">{share}</span>
                  ) : (
                    <>
                      <span className="zones__count num">{cell.count}</span>
                      <span className="zones__share num">{share}</span>
                    </>
                  );
                const said = mode === "share" ? share : fmt.count(cell.count, ...unit);
                return (
                  <td key={c} className="zones__cell" data-empty={cell.count === 0} data-strong={k > 0.6} style={{ ["--k" as string]: k.toFixed(3) }}>
                    {ids && onOpen ? (
                      <button type="button" className="zones__btn" onClick={() => onOpen(ids, label)} aria-label={`${label}: ${said}. Показать розыгрыши`}>{body}</button>
                    ) : (
                      <span className="zones__inner"><span className="sr-only">{label}: </span>{body}</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {half === "them" && <p className="zones__net zones__net--bottom">сетка</p>}
    </div>
  );
}
