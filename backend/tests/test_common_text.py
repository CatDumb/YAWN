import unicodedata

import pytest

from apps.common.text import fold_text


@pytest.mark.parametrize(
    ("value", "folded"),
    [
        ("Nguyễn", "nguyen"),
        ("Đặng Thị Ước", "dang thi uoc"),
        ("đ", "d"),
        ("ADA_100%", "ada_100%"),
        ("", ""),
    ],
)
def test_fold_text_ignores_accents_and_case(value, folded):
    assert fold_text(value) == folded
    assert fold_text(unicodedata.normalize("NFD", value)) == folded
