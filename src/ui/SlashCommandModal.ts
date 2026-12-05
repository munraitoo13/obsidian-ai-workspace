import { App, FuzzySuggestModal } from "obsidian";
import { SlashCommandItem } from "../types/domain";

export class SlashCommandModal extends FuzzySuggestModal<SlashCommandItem> {
  private readonly commands: SlashCommandItem[];
  private readonly onSelectCommand: (cmd: SlashCommandItem) => void;

  constructor(
    app: App,
    commands: SlashCommandItem[],
    onSelectCommand: (cmd: SlashCommandItem) => void
  ) {
    super(app);
    this.commands = commands;
    this.onSelectCommand = onSelectCommand;
    this.setPlaceholder("Select a slash command (/)...");
  }

  getItems(): SlashCommandItem[] {
    return this.commands;
  }

  getItemText(item: SlashCommandItem): string {
    return item.description ? `/${item.name} — ${item.description}` : `/${item.name}`;
  }

  onChooseItem(item: SlashCommandItem): void {
    this.onSelectCommand(item);
  }
}
