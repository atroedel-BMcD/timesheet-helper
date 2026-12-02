# Timesheet Helper

A Tampermonkey userscript for the Burns & McDonnell Unanet timesheet. It keeps favorites and usage history in Tampermonkey storage in your Chrome profile.

## Install

1. In Chrome with Tampermonkey enabled, open the Tampermonkey dashboard and choose **Create a new script**.
2. Replace the template with the entire contents of `Timesheet Helper.user.js` and save it in Tampermonkey.
3. Open or reload a Unanet timesheet in **Edit** mode. Choose **Timesheet Helper** in the lower-right corner. The launcher is also available on individual read-only timesheets for history import.

## Use the helper

- **Search and favorites.** Type part of a project number, project name, task code, or task name. The helper searches rows on the current sheet, favorites, and history. Select a project and click **Search Unanet** to look for other tasks on that project. If a project is missing from the picker, select it in an empty native Unanet row, then click **Refresh projects**. Click the star to add or remove a favorite.
- **History.** Open any completed timesheet and click **Import charges** in the helper. Repeat for each period you want to include. **Recent** sorts charges by date. **Most Used** counts distinct timesheets, so reimporting a period does not increase the count. A successful **Apply to form** is also recorded as use, including when you later discard the unsaved form.
- **Daily split.** Select the charges, open **Split**, enter the hours you actually worked on each date, and choose the increment your Unanet profile accepts. Blank days are skipped. If a daily total does not divide evenly, the helper rotates the extra increments among the charges to preserve the day’s total.
- **Preview and apply.** **Preview split** shows the daily and per-charge totals. **Apply to form** fills editable hours and uses Unanet’s own project and task pickers for any new charge rows. If you need more blank rows, add them using Unanet and preview again. The helper stops if a target already has hours, the charge is ambiguous, or a native picker cannot validate a charge. Review project, task, labor category, location, pay code, and hours in Unanet, then use its **Save** or **Submit** when ready.

The first Friday is labeled **PM** and the last Friday **AM** for the Friday-to-Friday period. The permitted increment can vary by configuration, so the helper asks for it once and remembers your choice.
