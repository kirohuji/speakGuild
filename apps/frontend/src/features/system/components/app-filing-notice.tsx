import { APP_FILING_LOOKUP_URL, APP_FILING_NUMBER } from '../app-filing'

export function AppFilingNotice({ numberOnly = false }: { numberOnly?: boolean }) {
  return (
    <div className="mt-3 space-y-1 text-center text-xs leading-5 text-muted-foreground">
      {!numberOnly && <p>App 备案号：{APP_FILING_NUMBER}</p>}
      <a
        href={APP_FILING_LOOKUP_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-block underline underline-offset-2 transition-colors hover:text-foreground"
      >
        {numberOnly ? APP_FILING_NUMBER : '工信部备案查询'}
      </a>
    </div>
  )
}
