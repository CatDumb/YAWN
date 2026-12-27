import unicodedata


def fold_text(value):
    """Reduce text for searching: no case, no accents, and đ as d."""
    decomposed = unicodedata.normalize("NFD", value.casefold())
    # đ is a letter of its own, so Unicode does not split it into d and a mark.
    return "".join(char for char in decomposed if not unicodedata.combining(char)).replace("đ", "d")
