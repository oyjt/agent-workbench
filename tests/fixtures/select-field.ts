import type { Locator } from '@playwright/test'

// Interact with the visible shadcn/Radix trigger and option, never its hidden
// form bridge. The data-value is the app's unencoded value.
export async function chooseOption(trigger: Locator, option: string | { label: string }) {
  await trigger.click()
  const list = trigger.page().getByRole('listbox')
  const item =
    typeof option === 'string'
      ? list.locator('[role="option"][data-value=' + JSON.stringify(option) + ']')
      : list.getByRole('option', { name: option.label, exact: true })
  await item.click()
}
