// The only place allocation's storage layout lives; a card's file is named by the card's id.
export const cardPdfPath = (cardId: string) => `allocation/admit-cards/${cardId}.pdf`;
