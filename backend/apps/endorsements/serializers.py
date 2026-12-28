from rest_framework import serializers

from apps.common.text import fold_text
from apps.endorsements.models import Endorsement


class ColleagueQuerySerializer(serializers.Serializer):
    q = serializers.CharField(max_length=100)

    def validate_q(self, value):
        # Measured per word, or "a a" would search for one letter; and folded, because accents
        # are ignored and may be characters of their own.
        if max(map(len, fold_text(value).split()), default=0) < 2:
            raise serializers.ValidationError("Enter at least 2 characters.")
        return value


class ColleagueSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    name = serializers.CharField()
    location = serializers.CharField(
        allow_null=True, help_text="Only when several people share this name."
    )
    email_ending = serializers.CharField(
        allow_null=True, help_text="Only when several people share this name and location."
    )


class TagColleaguesSerializer(serializers.Serializer):
    colleague_ids = serializers.ListField(
        child=serializers.IntegerField(min_value=1), min_length=1, max_length=5
    )


class EndorsementHistorySerializer(serializers.Serializer):
    state = serializers.ChoiceField(choices=Endorsement.State.choices)
    at = serializers.DateTimeField()


class ClaimEndorsementSerializer(serializers.ModelSerializer):
    """For the manager who owns the approval. Names may be blank; never fall back to email."""

    colleague_name = serializers.CharField(source="colleague.user.get_full_name", read_only=True)
    history = EndorsementHistorySerializer(many=True, read_only=True)

    class Meta:
        model = Endorsement
        fields = ["id", "colleague_name", "state", "history"]


class OwnerEndorsementSerializer(ClaimEndorsementSerializer):
    can_remove = serializers.BooleanField(read_only=True)

    class Meta(ClaimEndorsementSerializer.Meta):
        fields = [*ClaimEndorsementSerializer.Meta.fields, "colleague_id", "can_remove"]


class OwnerSummarySerializer(serializers.Serializer):
    can_tag = serializers.BooleanField()
    results = OwnerEndorsementSerializer(many=True)


class EndorsementRequestSerializer(serializers.ModelSerializer):
    """The colleague's whole view of someone else's record. Adding a field here is a leak."""

    owner_name = serializers.CharField(source="record.employee.user.get_full_name", read_only=True)
    work_date = serializers.DateField(source="record.work_date", read_only=True)
    location_choice = serializers.CharField(source="record.location_choice", read_only=True)
    can_answer = serializers.SerializerMethodField()

    def get_can_answer(self, obj) -> bool:
        return not obj.is_closed

    class Meta:
        model = Endorsement
        fields = ["id", "owner_name", "work_date", "location_choice", "state", "can_answer"]


class EndorsementRequestPageSerializer(serializers.Serializer):
    results = EndorsementRequestSerializer(many=True)
    next_page = serializers.IntegerField(allow_null=True)


class EndorsementCountSerializer(serializers.Serializer):
    count = serializers.IntegerField()
